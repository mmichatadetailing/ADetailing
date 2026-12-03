// Executed by Node's test runner (npm run test:delivery), separately from Vitest.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { safeSql, planMigrations, reviewFile } from "./policy.mjs";
import { connection, deploy, guardedProject } from "./supabase.mjs";
import { mergeValidated, inspectFiles } from "./merge.mjs";

const old = { name:"202611220033_fixture.sql", sql:"select 1;" };
const additive = { name:"202612030034_note.sql", sql:"ALTER TABLE public.clients ADD COLUMN vehicle_note text;" };
const risky = { name:"202612040035_correction.sql", sql:"delete from public.clients;" };
const head = "1".repeat(40), base = "2".repeat(40), tested = "3".repeat(40), merged = "4".repeat(40);
const owner = {id:123}, repo = {full_name:"mmichatadetailing/ADetailing",owner};
const pr = {number:3,state:"open",draft:false,user:owner,base:{ref:"main",sha:base,repo},head:{ref:"codex/notes",sha:head,repo},merge_commit_sha:tested,changed_files:1,mergeable:true,mergeable_state:"clean"};
const event = {repository:repo,workflow_run:{id:123456,path:".github/workflows/validation.yml",event:"pull_request",conclusion:"success",head_repository:repo,head_sha:head,head_branch:pr.head.ref,pull_requests:[{number:3}]}};
const passing = {jobs:[{name:"Tests ADetailing",conclusion:"success",steps:[{name:`Révisions validées ${base} ${head} ${tested}`,conclusion:"success"}]}]};
const ui = {filename:"src/components/calendar.tsx",status:"modified",patch:"@@ -1 +1 @@\n-<p>Ancien titre</p>\n+<h2>Planning</h2>",additions:1,deletions:1};
const migration = {filename:"supabase/migrations/" + additive.name,status:"added",sha:head};
const blob = (sql) => ({sha:head,encoding:"base64",size:Buffer.byteLength(sql),content:Buffer.from(sql).toString("base64")});

for (const sql of [additive.sql, "-- Une description métier\nCREATE INDEX idx_client ON public.clients (id, vehicle_note);", "alter table public.vehicles add column if not exists note text null;\ncreate index if not exists idx_vehicle on public.vehicles using btree (id);"]) {
  test("DDL additif accepté : " + sql.slice(-50), () => assert.equal(safeSql(sql),true));
}
for (const sql of ["", "DROP TABLE public.clients;", "truncate public.clients;", "DELETE FROM public.clients;", "UPDATE public.clients SET x = 1;",
  "GRANT SELECT ON public.clients TO anon;", "revoke select on public.clients from authenticated;", "create policy example on public.clients using (true);",
  "alter table public.clients disable row level security;", "alter table public.profiles add column owner_id uuid;", "create table public.leak(id int);",
  "alter table public.clients add column role text;", "alter table public.clients add column secret text default 'x';",
  "alter table public.clients add column note text, drop column phone;", "create unique index idx on public.clients (id);",
  "create index idx on public.clients ((some_func(id)));", "do $$ begin execute 'x'; end $$;", "/*masqué*/ grant all on public.clients to anon;",
  "\\i autre.sql", additive.sql+"\n-- commentaire\rDELETE FROM public.clients;", additive.sql+"\ncommit;", "alter table public.clients add column note text"]) {
  test("SQL non automatisé : " + JSON.stringify(sql).slice(0,70), () => assert.equal(safeSql(sql),false));
}
test("vérifie tout le lot distant avant toute écriture, même si la dernière migration est sûre", () => {
  let writes = 0;
  assert.throws(() => deploy({files:[old,risky,additive],readVersions:()=>["202611220033"],execute:()=>writes++}),/ACCORD EXPLICITE/);
  assert.equal(writes,0);
  for (const bad of [[],["202611220034"],["202611220033","202611220033"]]) {
    assert.throws(() => deploy({files:[old,additive],readVersions:()=>bad,execute:()=>writes++}));
  }
  assert.equal(writes,0);
});
test("une relance à jour n’écrit rien et un envoi est revérifié", () => {
  let applied = ["202611220033"], writes = 0;
  const args = {files:[old,additive],readVersions:()=>applied,execute:(_,pending)=>{writes++; assert.deepEqual(pending,[additive]); applied=[...applied,"202612030034"];}};
  deploy(args); deploy(args); assert.equal(writes,1);
  assert.throws(()=>deploy({...args,readVersions:()=>["202611220033"],execute:()=>{}}),/après migration/);
});
test("la copie d’exécution ne peut jamais rejouer un ancien script si l’historique change", () => {
  const root = mkdtempSync(join(tmpdir(),"adetailing-fixture-"));
  try {
    guardedProject(root,[risky,additive],[additive]);
    assert.equal(readFileSync(join(root,"supabase/migrations",additive.name),"utf8"),additive.sql);
    const sentinel = readFileSync(join(root,"supabase/migrations",risky.name),"utf8");
    assert.doesNotMatch(sentinel,/delete from/i); assert.match(sentinel,/raise exception/i);
  } finally { rmSync(root,{recursive:true,force:true}); }
});
test("référence de projet exacte, connexion chiffrée, port de session et aucune redirection de cible", () => {
  const ref = "a".repeat(20);
  const correct = `postgresql://postgres.${ref}:example@aws-0-eu-west-1.pooler.supabase.com:5432/postgres`;
  assert.match(connection(correct,ref),/sslmode=require/);
  for (const invalid of [correct.replace(ref,"b".repeat(20)),correct.replace("5432","6543"),correct+"?host=other",correct+"?sslmode=disable",correct.replace("supabase.com","example.org")]) assert.throws(()=>connection(invalid,ref));
});
test("une migration non conforme, une réécriture historique et une modification de la barrière bloquent la PR", async () => {
  assert.match(await inspectFiles([migration],async()=>blob(risky.sql),base),/Accord requis/);
  assert.match(await inspectFiles([{...migration,status:"modified"}],async()=>{},base),/migration/);
  assert.match(await inspectFiles([{...ui,previous_filename:".github/workflows/a.yml"}],async()=>{},base),/Renommage/);
  assert.ok(reviewFile(".github/workflows/validation.yml","modified"));
  assert.ok(reviewFile("src/app/api/team/members/route.ts","modified"));
  assert.ok(reviewFile("src/components/form.tsx","modified","+.delete("));
  assert.match(await inspectFiles([{...ui,additions:2}],async()=>{},base),/incomplet/);
  const api = async path=>path.startsWith("/git/")?blob(additive.sql):[{name:old.name}];
  assert.equal(await inspectFiles([migration],api,base),null);
  assert.match(await inspectFiles([{...migration,filename:"supabase/migrations/202601010033_old.sql"}],api,base),/hors ordre/);
  assert.throws(()=>planMigrations([old,{...old,name:"202611220033_other.sql"}],[]),/double/);
});
function fakeApi({pull=pr,fresh=pull,jobs=passing,files=[ui],main=base,sql=additive.sql} = {}) {
  const calls = []; let reads=0;
  const api = async (path,method="GET",body) => {
    calls.push({path,method,body});
    if (path === "/pulls/3") return ++reads === 1 ? pull : fresh;
    if (path.startsWith("/actions/")) return jobs;
    if (path.includes("/files?")) return files;
    if (path === "/git/ref/heads/main") return {object:{sha:main}};
    if (path.startsWith("/git/blobs/")) return blob(sql);
    if (path.startsWith("/contents/")) return [{name:old.name}];
    if (path === "/pulls/3/merge" && method === "PUT") return {merged:true,sha:merged};
    throw new Error("Appel inattendu : " + path);
  };
  return {api,calls};
}
test("seule la tête propriétaire testée est fusionnée ; pas de déploiement SQL pour de l’interface", async () => {
  const {api,calls}=fakeApi();
  assert.deepEqual(await mergeValidated(event,api),{merged:true,revision:merged,migrations:false});
  assert.deepEqual(calls.at(-1),{method:"PUT",path:"/pulls/3/merge",body:{sha:head,merge_method:"merge"}});
  assert.equal((await mergeValidated(event,fakeApi({files:[migration]}).api)).migrations,true);
  const stop = await mergeValidated(event,fakeApi({files:[migration],sql:risky.sql}).api);
  assert.equal(stop.reviewRequired,true); assert.equal(stop.merged,false);
});
test("échec, fork, contrôle absent, PR en brouillon, auteur différent, nouvelle révision ou nouvelle base : jamais de fusion", async () => {
  for (const patch of [{conclusion:"failure"},{event:"push"},{head_repository:{full_name:"other/repo"}},{path:"other.yml"}]) {
    const {api,calls}=fakeApi(); assert.equal((await mergeValidated({...event,workflow_run:{...event.workflow_run,...patch}},api)).merged,false); assert.equal(calls.length,0);
  }
  for (const cfg of [{jobs:{jobs:[]}},{pull:{...pr,draft:true}},{pull:{...pr,user:{id:999}}},{fresh:{...pr,head:{...pr.head,sha:merged}}},{main:merged},
    {pull:{...pr,mergeable_state:"blocked"}},{pull:{...pr,labels:[{name:"publication-manuelle"}]}},{files:[migration],sql:risky.sql}]) {
    const {api,calls}=fakeApi(cfg); assert.equal((await mergeValidated(event,api)).merged,false); assert.ok(calls.every(c=>c.method==="GET"));
  }
});
