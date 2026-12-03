import { execFileSync } from "node:child_process";
import { lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { migrationDir, planMigrations, version } from "./policy.mjs";

export function connection(raw, ref) {
  if (!raw || !/^[a-z0-9]{20}$/.test(ref || "")) throw new Error("Configurer SUPABASE_DB_URL et SUPABASE_PROJECT_REF dans l’environnement GitHub supabase-production.");
  let url;
  try { url = new URL(raw); } catch { throw new Error("Adresse de connexion Supabase invalide."); }
  const direct = url.hostname === "db." + ref + ".supabase.co";
  const pool = /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname) && url.username.endsWith("." + ref);
  if (!/^postgres(?:ql)?:$/.test(url.protocol) || !(direct || pool) || (url.port && url.port !== "5432") || url.pathname !== "/postgres" || !url.password || !url.username || url.hash)
    throw new Error("Le projet ou la connexion PostgreSQL ne correspond pas à la cible de production.");
  if ([...url.searchParams.keys()].some(k => k !== "sslmode") || !["require","verify-full",null].includes(url.searchParams.get("sslmode")))
    throw new Error("Connexion PostgreSQL non autorisée : SSL requis.");
  url.searchParams.set("sslmode", url.searchParams.get("sslmode") || "require");
  return url.toString();
}

export function loadMigrations(dir) {
  return readdirSync(dir).map(name => {
    version(name);
    const file = join(dir, name);
    if (!lstatSync(file).isFile()) throw new Error("Migration non régulière : " + name);
    return { name, sql: readFileSync(file, "utf8") };
  });
}

export function guardedProject(root, files, pending) {
  const folder = join(root, "supabase", "migrations");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(root, "supabase", "config.toml"), 'project_id = "adetailing-release"\n[db]\nmajor_version = 17\n[db.seed]\nenabled = false\n');
  const permitted = new Set(pending.map(f => f.name));
  for (const f of files) writeFileSync(join(folder, f.name), permitted.has(f.name) ? f.sql :
    "DO $$ BEGIN RAISE EXCEPTION 'Historique modifie depuis la verification : deploiement interrompu'; END $$;\n");
}

function run(bin, args, env = process.env) {
  try { return execFileSync(bin, args, { env, encoding:"utf8", stdio:["ignore","pipe","pipe"], timeout:120_000 }); }
  catch { throw new Error(bin + " a échoué. Déploiement interrompu ; aucune donnée de connexion n’est journalisée."); }
}

export function deploy({ files, readVersions, execute }) {
  const { pending, blocked, digest } = planMigrations(files, readVersions());
  if (!pending.length) { console.log("Supabase est à jour."); return; }
  console.log("Lot " + digest + " : " + pending.map(f => f.name).join(", "));
  if (blocked.length) throw new Error("ACCORD EXPLICITE REQUIS. Aucune migration du lot appliquée : " + blocked.map(f => f.name).join(", "));
  execute(files, pending);
  if (planMigrations(files, readVersions()).pending.length) throw new Error("La vérification après migration n’a pas confirmé le lot.");
  console.log("Migrations appliquées et vérifiées.");
}

export function releaseToDatabase(files, url) {
  deploy({ files, readVersions: () => {
    const db = new URL(url);
    const rows = run("psql", ["-XAtw","-v","ON_ERROR_STOP=1","-c","select version from supabase_migrations.schema_migrations order by version"], { ...process.env,
      PGHOST:db.hostname, PGPORT:db.port || "5432", PGDATABASE:db.pathname.slice(1), PGUSER:decodeURIComponent(db.username), PGPASSWORD:decodeURIComponent(db.password),
      PGSSLMODE:db.searchParams.get("sslmode"), PGCONNECT_TIMEOUT:"15" }).trim();
    return rows ? rows.split(/\r?\n/) : [];
  }, execute: (all, pending) => {
    const root = mkdtempSync(join(tmpdir(), "adetailing-release-"));
    try {
      guardedProject(root, all, pending);
      const args = ["db","push","--workdir",root,"--db-url",url];
      run("supabase", [...args,"--dry-run"]);
      run("supabase", [...args,"--yes"]);
    } finally { rmSync(root, { recursive:true, force:true }); }
  } });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const url = connection(process.env.SUPABASE_DB_URL, process.env.SUPABASE_PROJECT_REF);
  releaseToDatabase(loadMigrations(resolve(migrationDir)), url);
}
