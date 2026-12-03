// The merge job imports this file from trusted main, never from a pull request.
import { createHash } from "node:crypto";

export const baseline = "202611220033";
export const migrationDir = "supabase/migrations/";
const filename = /^(\d{12}|\d{14})_[a-z0-9][a-z0-9_]*\.sql$/;
const businessTables = new Set("assets clients expenses interventions intervention_items leads payments reviews services vehicles monthly_objectives".split(" "));
const identifier = "[a-z][a-z0-9_]{0,62}";
const column = new RegExp("^alter table public\\.(" + identifier + ") add column (?:if not exists )?(" + identifier + ") (?:text|integer|bigint|smallint|boolean|date|uuid|numeric|timestamp with time zone)(?: null)?$", "i");
const index = new RegExp("^create index (?:if not exists )?" + identifier + " on public\\.(" + identifier + ") (?:using btree )?\\( *" + identifier + "(?: *, *" + identifier + ")* *\\)$", "i");

export function version(name) {
  const match = filename.exec(name);
  if (!match) throw new Error("Nom de migration non reconnu : " + name);
  return match[1];
}

// Allow only simple additive DDL. SQL is not made safe by stripping forbidden keywords.
// In particular: no quoted expressions, defaults, dynamic SQL, functions, grants,
// new tables exposed through the API, triggers, DML, extensions or RLS changes.
export function safeSql(sql) {
  if (typeof sql !== "string" || Buffer.byteLength(sql) > 256_000 || sql.includes("\0")) return false;
  const body = sql.replace(/\r\n?/g, "\n").split("\n").filter(line => !/^[ \t]*--/.test(line)).join("\n").trim();
  if (!body.endsWith(";") || /[^\x09\x0a\x20-\x7e]/.test(body)) return false;
  return body.slice(0, -1).split(";").every(statement => {
    const text = statement.trim().replace(/[ \t\n]+/g, " ").toLowerCase();
    const c = column.exec(text);
    if (c) return businessTables.has(c[1]) && !/(^|_)(admin|role|roles|access|acl|permission|permissions|owner|auth|token|secret|password|scope|policy|organization|tenant|member|user|visibility|public|private|active|deleted|archived)(_|$)/.test(c[2]);
    const i = index.exec(text);
    return !!i && businessTables.has(i[1]);
  });
}

export function planMigrations(files, applied) {
  const sorted = [...files].sort((a, b) => version(a.name).localeCompare(version(b.name), "en"));
  const ids = sorted.map(f => version(f.name));
  if (new Set(ids).size !== ids.length || new Set(applied).size !== applied.length) throw new Error("Versions de migration en double.");
  if (applied.length > ids.length || applied.some((v, i) => v !== ids[i])) throw new Error("L’historique Supabase ne correspond pas au dépôt. Aucune migration appliquée.");
  const pending = sorted.slice(applied.length);
  const blocked = pending.filter(f => version(f.name) <= baseline || !safeSql(f.sql));
  const hash = createHash("sha256");
  for (const f of pending) hash.update(f.name).update("\0").update(f.sql).update("\0");
  return { pending, blocked, digest: hash.digest("hex") };
}

// Even an owner-authored PR cannot automatically change the gate that judges it.
// Unrecognised production areas go to review. Tests and documents are not run
// with write credentials. Cosmetic changes must not mask a sensitive backend edit.
export function reviewFile(path, status, patch = "") {
  if (path.startsWith(migrationDir)) {
    if (status !== "added" || !filename.test(path.slice(migrationDir.length))) return "migration modifiée, renommée ou supprimée";
    return null; // contents + monotonic version checked separately
  }
  if (path === "README.md" || /^docs\/.+\.md$/.test(path) || /^e2e\/.+\.spec\.ts$/.test(path) || /^public\/.+\.(?:png|jpe?g|webp|gif|ico|woff2?)$/.test(path)) return null;
  if (path.startsWith("src/") && /\.(?:test|spec)\.[jt]sx?$/.test(path)) return null;
  if (!/^(?:src\/(?:components\/|app\/\(app\)\/|lib\/domain\/|app\/globals\.css$))/.test(path) ||
      /(?:^|\/)(?:auth|permissions?|roles?|member-roles|team|equipe|compte|workspace-provider)(?:[./-]|$)/i.test(path))
    return "infrastructure, accès ou code serveur à examiner";
  if (!patch || status === "removed" || status === "renamed") return "modification sans diff vérifiable ou retrait de code";
  const changed = patch.split("\n").filter(line => /^[+-](?![+-])/.test(line)).join("\n");
  if (/\.\s*(?:delete|remove|rpc)\s*\(|\b(?:delete|remove|purge|archive|grant|revoke)[A-Z]\w*\s*\(|\bmethod\s*:\s*["']DELETE|\b(?:service_role|SUPABASE_SERVICE_ROLE_KEY|permissions?|canManage\w*|isAdmin|organizationId|userRole)\b|\b(?:eval|Function)\s*\(/.test(changed))
    return "opération de suppression ou d’autorisation à examiner";
  return null;
}
