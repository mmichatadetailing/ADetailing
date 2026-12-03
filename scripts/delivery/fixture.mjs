// Acceptance test: the only target is the disposable service defined in validation.yml.
// Never read credentials or a database URL from the environment in this script.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guardedProject, releaseToDatabase } from "./supabase.mjs";

const db = "postgresql://postgres:demo_only@127.0.0.1:55432/adetailing_ci_proof?sslmode=disable";
const query = sql => execFileSync("psql", [db,"-XAtw","-v","ON_ERROR_STOP=1","-c",sql],{encoding:"utf8"}).trim();
assert.equal(query("select current_database()"), "adetailing_ci_proof");
const initial = { name:"202611220033_fixture.sql", sql:"create table public.clients (id integer primary key); insert into public.clients values (1);" };
const normal = { name:"202612030034_notes.sql", sql:"alter table public.clients add column vehicle_note text;" };
const later = { name:"202612040035_index.sql", sql:"create index idx_later on public.clients (id);" };
const risky = { name:"202612050036_risky.sql", sql:"delete from public.clients;" };
const root = mkdtempSync(join(tmpdir(),"adetailing-ci-db-"));
try {
  guardedProject(root,[initial],[initial]);
  execFileSync("supabase", ["db","push","--workdir",root,"--db-url",db,"--yes"],{stdio:"inherit"});
} finally { rmSync(root,{recursive:true,force:true}); }
releaseToDatabase([initial,normal],db);
releaseToDatabase([initial,normal],db);
assert.equal(query("select count(*) from public.clients where vehicle_note is null"), "1");
assert.throws(()=>releaseToDatabase([initial,normal,later,risky],db),/ACCORD EXPLICITE/);
assert.equal(query("select count(*) from supabase_migrations.schema_migrations"),"2");
assert.equal(query("select count(*) from public.clients"),"1");
assert.equal(query("select to_regclass('public.idx_later') is null"),"t");
