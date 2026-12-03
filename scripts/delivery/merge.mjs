import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { baseline, migrationDir, reviewFile, safeSql, version } from "./policy.mjs";

const sha = s => /^[0-9a-f]{40}$/.test(s ?? "");
const no = reason => ({ merged:false, reason });
const ownerRepo = "mmichatadetailing/ADetailing";
const ciPath = ".github/workflows/validation.yml";

export async function inspectFiles(files, api, baseSha) {
  let migration = false;
  for (const f of files) {
    if (f.previous_filename || !["added","modified","removed"].includes(f.status)) return "Renommage ou statut de fichier à examiner.";
    const reason = reviewFile(f.filename, f.status, f.patch);
    if (reason) return reason + " : " + JSON.stringify(f.filename);
    if (f.filename.startsWith("src/") && !/\.(?:test|spec)\.[jt]sx?$/.test(f.filename)) {
      const lines = (f.patch || "").split("\n");
      if (lines.filter(s => s.startsWith("+")).length !== f.additions || lines.filter(s => s.startsWith("-")).length !== f.deletions) return "Diff incomplet : examen requis.";
    }
    if (!f.filename.startsWith(migrationDir)) continue;
    migration = true;
    if (!sha(f.sha)) return "Migration illisible.";
    const blob = await api("/git/blobs/" + f.sha);
    if (blob.sha !== f.sha || blob.encoding !== "base64" || blob.size > 256_000) return "Migration illisible.";
    const bytes = Buffer.from(blob.content, "base64");
    if (bytes.length !== blob.size || !safeSql(bytes.toString("utf8"))) return "Accord requis pour la migration " + JSON.stringify(f.filename);
  }
  if (migration) {
    const base = await api("/contents/supabase/migrations?ref=" + baseSha);
    if (!Array.isArray(base) || !base.length || base.length >= 1000) return "Historique de migrations incomplet.";
    const previous = base.map(f => version(f.name)).sort().at(-1);
    const ids = files.filter(f => f.filename.startsWith(migrationDir)).map(f => version(f.filename.slice(migrationDir.length)));
    if (new Set(ids).size !== ids.length || ids.some(id => id <= previous || id <= baseline)) return "Nouvelle migration hors ordre ou version en double.";
  }
  return null;
}

export async function mergeValidated(event, api, waitForChecks = async () => false) {
  const run = event.workflow_run;
  if (event.repository?.full_name !== ownerRepo || run?.event !== "pull_request" || run.conclusion !== "success" ||
      run.path !== ciPath || run.head_repository?.full_name !== ownerRepo || !sha(run.head_sha) || !Number.isSafeInteger(run.id))
    return no("Ce résultat ne provient pas des tests d’une PR interne.");
  let pulls = run.pull_requests ?? [];
  if (!pulls.length) pulls = (await api("/commits/" + run.head_sha + "/pulls?per_page=100")).filter(p => p.state === "open" && p.base.ref === "main");
  if (pulls.length !== 1 || !Number.isSafeInteger(pulls[0].number)) return no("Pas de PR unique à publier.");
  const url = "/pulls/" + pulls[0].number;
  const pr = await api(url);
  const eligible = p => p.state === "open" && !p.draft && !p.merged && p.user?.id === event.repository.owner.id &&
    p.base?.repo?.full_name === ownerRepo && p.base.ref === "main" && p.head?.repo?.full_name === ownerRepo &&
    p.head.ref === run.head_branch && p.head.ref.startsWith("codex/") && !(p.labels ?? []).some(l => l.name === "publication-manuelle");
  if (!eligible(pr)) return no("PR non éligible (auteur, dépôt, branche, brouillon ou publication manuelle).");
  const head = pr.head.sha, base = pr.base.sha, tested = pr.merge_commit_sha;
  if (![head,base,tested].every(sha) || ![head,tested].includes(run.head_sha)) return no("La PR a changé depuis les tests.");
  const jobs = await api("/actions/runs/" + run.id + "/jobs?filter=latest&per_page=100");
  const proof = "Révisions validées " + base + " " + head + " " + tested;
  if (!jobs.jobs?.some(j => j.name === "Tests ADetailing" && j.conclusion === "success" && j.steps?.some(s => s.name === proof && s.conclusion === "success")))
    return no("Les tests ne couvrent pas les révisions actuelles de la branche et de main. Actualiser la branche puis relancer les tests.");
  if (!Number.isSafeInteger(pr.changed_files) || pr.changed_files < 1 || pr.changed_files > 1000) return no("Taille de la PR à examiner.");
  const files = [];
  for (let page = 1; page <= Math.ceil(pr.changed_files / 100); page++) files.push(...await api(url + "/files?per_page=100&page=" + page));
  if (files.length !== pr.changed_files) return no("Liste de fichiers incomplète.");
  const reason = await inspectFiles(files, api, base);
  if (reason) return { ...no(reason), reviewRequired:true };
  for (let attempt = 0; ; attempt++) {
    const [fresh, main] = await Promise.all([api(url),api("/git/ref/heads/main")]);
    if (!eligible(fresh) || main.object?.sha !== base || fresh.head.sha !== head || fresh.merge_commit_sha !== tested)
      return no("PR ou branche main modifiée : une nouvelle validation est nécessaire.");
    if (fresh.mergeable === true && fresh.mergeable_state === "clean") break;
    if (!["unknown","unstable","blocked"].includes(fresh.mergeable_state) || !await waitForChecks(attempt))
      return no("Fusion bloquée ou autres contrôles non terminés. Aucune règle GitHub n’est contournée.");
  }
  const result = await api(url + "/merge", "PUT", { sha:head, merge_method:"merge" });
  if (!result.merged || !sha(result.sha)) throw new Error("GitHub n’a pas confirmé la fusion.");
  return { merged:true, revision:result.sha, migrations:files.some(f => f.filename.startsWith(migrationDir)) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH,"utf8"));
  const api = async (path, method = "GET", data) => {
    const res = await fetch("https://api.github.com/repos/" + ownerRepo + path, { method, redirect:"error",
      headers:{ Accept:"application/vnd.github+json", Authorization:"Bearer " + process.env.GH_TOKEN, "X-GitHub-Api-Version":"2022-11-28" },
      ...(data ? { body:JSON.stringify(data) } : {}), signal:AbortSignal.timeout(25_000) });
    if (!res.ok) throw new Error("GitHub a refusé la vérification ou la fusion : HTTP " + res.status);
    return res.json();
  };
  const result = await mergeValidated(event,api,async attempt => {
    if (attempt >= 16) return false;
    await new Promise(resolve => setTimeout(resolve,15_000)); return true;
  });
  const message = result.merged ? "Fusion confirmée : " + result.revision : "Pas de fusion automatique : " + result.reason;
  console.log(message);
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + "\n");
  appendFileSync(process.env.GITHUB_OUTPUT, "migrations=" + Boolean(result.merged && result.migrations) + "\nrevision=" + (result.revision || "") + "\n");
  if (result.reviewRequired) {
    const request = "Melvyn : examen requis pour cette révision. Si des données ou des droits sont concernés, ton accord explicite est nécessaire avant tout envoi.";
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, "\n" + request + "\n");
    console.error(request);
    process.exitCode = 1; // show the pending decision as a GitHub Actions failure, not a green merge
  }
}
