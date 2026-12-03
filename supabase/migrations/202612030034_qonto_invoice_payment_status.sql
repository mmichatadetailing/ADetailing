-- Patch only the two active posting paths (029 renamed by 030, and 032).
-- The document and payment states are separate enums. Keep the existing
-- remaining-balance, duplicate, tenant and locking checks exactly as written.
-- No financial rows, grants or policies are changed by this migration.
do $migration$
declare
  old_test constant text := $sql$i.status not in ('cancelled','credit_note','paid')$sql$;
  new_test constant text := $sql$i.status not in ('cancelled','credit_note') and i.payment_status <> 'paid'$sql$;
  target record;
  original pg_catalog.pg_proc%rowtype;
  patched pg_catalog.pg_proc%rowtype;
  definition text;
  body text;
begin
  for target in select * from (values
    ('public.post_qonto_single_transaction(uuid,bigint,timestamptz,jsonb)'::regprocedure, '5db31d0c6939a7279802502aecd034ac'),
    ('public.register_qonto_service_credit(uuid,uuid,bigint,timestamptz,timestamptz,jsonb,uuid)'::regprocedure, '6738a6ac637c400a80da5f87db5f30e7')
  ) as known(fn, source_hash) loop
    select * into strict original from pg_catalog.pg_proc where oid = target.fn;
    body := replace(original.prosrc, chr(13), '');
    if strpos(body, new_test) > 0 and md5(replace(body, new_test, old_test)) = target.source_hash then
      continue; -- already exactly the expected correction
    end if;
    if md5(body) <> target.source_hash or strpos(body, old_test) = 0 then
      raise exception 'Unexpected Qonto function definition: %. No change applied.', target.fn;
    end if;
    definition := pg_catalog.pg_get_functiondef(target.fn);
    execute replace(definition, old_test, new_test);
    select * into strict patched from pg_catalog.pg_proc where oid = target.fn;
    if patched.prosrc <> replace(original.prosrc, old_test, new_test)
       or row(patched.proowner, patched.proacl, patched.prosecdef, patched.proconfig)
          is distinct from row(original.proowner, original.proacl, original.prosecdef, original.proconfig) then
      raise exception 'Unexpected change to the Qonto function or its privileges: %.', target.fn;
    end if;
  end loop;
end
$migration$;
