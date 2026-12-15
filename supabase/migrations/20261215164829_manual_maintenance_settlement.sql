-- No backfill. The contract price is never changed. Only an explicit manual
-- settlement can give one period a final price different from its forecast.
alter table public.maintenance_billing_periods add column qonto_planned_amount_cents bigint;

-- A bank reversal goes through the existing unlink/repair path. Restore the
-- price (and a pre-existing, manually recorded receipt) in that transaction.
create function adetailing_bank_private.restore_maintenance_price() returns trigger
language plpgsql set search_path='' as $$
declare b public.maintenance_billing_periods%rowtype;
begin
  select bp.* into b from public.payments p join public.maintenance_billing_periods bp
    on bp.id=p.maintenance_billing_period_id and bp.organization_id=p.organization_id
    where p.id=old.payment_id and p.organization_id=old.organization_id
      and bp.qonto_planned_amount_cents is not null for update of bp;
  if found then
    update public.maintenance_billing_periods set amount_cents=b.qonto_planned_amount_cents,
      qonto_planned_amount_cents=null where id=b.id;
    if not old.created_entry then
      update public.payments set amount_cents=b.qonto_planned_amount_cents where id=old.payment_id and organization_id=old.organization_id;
    end if;
  end if;
  return new;
end $$;
revoke all on function adetailing_bank_private.restore_maintenance_price() from public,anon,authenticated,service_role;
create trigger restore_manual_maintenance_price after update of payment_id on public.bank_transactions
for each row when (old.payment_id is not null and new.payment_id is null and old.posting_kind='matched')
execute function adetailing_bank_private.restore_maintenance_price();

-- Reading an installment or a chosen journal entry never writes. Keep the
-- proven eligibility rules, row locks, synthetic-job audit and idempotent
-- posting primitive from 035. No new auto-matching rule or payment source.
create function adetailing_bank_private.manual_maintenance_settlement(target_org uuid, target_period uuid,
  transaction_filter uuid, search_query text, page_offset int, confirmation jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare b public.maintenance_billing_periods%rowtype; t public.bank_transactions%rowtype;
  p public.payments%rowtype; enabled_connection boolean; options jsonb; linked jsonb;
  needle text:=public.qonto_identity(left(coalesce(search_query,''),160));
begin
  if auth.uid() is null or not exists(select 1 from public.organization_members m where m.organization_id=target_org
    and m.profile_id=auth.uid() and m.active and m.role in ('admin','partner')) then
    raise exception 'Action réservée aux associés et administrateurs.'; end if;
  if confirmation is not null then
    if jsonb_typeof(confirmation)<>'object' or transaction_filter is null or not (confirmation ?&
      array['planned','amount','settledAt','version','sourceJob','receipt','acceptDifference']) then
      raise exception 'Sélectionnez puis confirmez une transaction.'; end if;
    select * into t from public.bank_transactions where organization_id=target_org and id=transaction_filter for update;
    if not found or (t.amount_cents,t.settled_at,t.remote_updated_at) is distinct from
      ((confirmation->>'amount')::bigint,(confirmation->>'settledAt')::timestamptz,(confirmation->>'version')::timestamptz)
      or t.side<>'credit' or t.currency<>'EUR' or t.status<>'completed' or t.amount_cents<=0 then
      raise exception 'Le mouvement bancaire a changé. Actualisez la liste.'; end if;
  end if;
  select (enabled and credentials_encrypted<>'') into enabled_connection from public.qonto_connections
    where organization_id=target_org for share;
  if enabled_connection is not true then
    if confirmation is not null then raise exception 'Connectez ou réactivez Qonto depuis le journal bancaire.'; end if;
    return jsonb_build_object('state','offline');
  end if;
  if confirmation is not null then
    perform 1 from public.maintenance_contracts c join public.maintenance_billing_periods bp on bp.contract_id=c.id
      and bp.organization_id=c.organization_id where bp.id=target_period and c.organization_id=target_org for share of c for update of bp;
  end if;
  select bp.* into b from public.maintenance_billing_periods bp join public.maintenance_contracts c on c.id=bp.contract_id
    and c.organization_id=bp.organization_id where bp.organization_id=target_org and bp.id=target_period
    and c.archived_at is null and bp.status in ('paid','due');
  if not found then raise exception 'Échéance introuvable, annulée ou archivée.'; end if;
  if confirmation is null then
    select * into p from public.payments where maintenance_billing_period_id=b.id and organization_id=target_org;
  else
    select * into p from public.payments where maintenance_billing_period_id=b.id and organization_id=target_org for update;
    if t.reconciliation='matched' and t.payment_id=p.id and b.status='paid'
       and coalesce(b.qonto_planned_amount_cents,b.amount_cents)=(confirmation->>'planned')::bigint then
      return jsonb_build_object('state','linked'); end if;
  end if;
  if (b.status='paid') is distinct from (p.id is not null) or b.qonto_planned_amount_cents is not null
    or (p.id is not null and (p.amount_cents<>b.amount_cents or p.maintenance_contract_id is distinct from b.contract_id
      or p.invoice_id is not null or p.intervention_id is not null or public.qonto_identity(p.method) ~ '^(en )?(especes?|liquides?|cash)$'
      or exists(select 1 from public.bank_transactions where payment_id=p.id)
      or exists(select 1 from public.bank_reconciliation_groups where payment_id=p.id))) then
    raise exception 'Cette échéance a déjà un règlement incompatible ou rattaché.'; end if;
  if confirmation is null then
    select coalesce(jsonb_agg(to_jsonb(o) order by o.same_amount desc,o.distance,o.settled_at desc,o.id),'[]'::jsonb) into options from (
      select opt.*,tx.amount_cents,tx.amount_cents=b.amount_cents same_amount,
        abs((tx.settled_at at time zone 'Europe/Paris')::date-coalesce((p.paid_at at time zone 'Europe/Paris')::date,b.due_on)) distance
      from public.bank_transactions tx
      cross join lateral adetailing_bank_private.maintenance_credit_options(target_org,tx.amount_cents,p.id is null,tx.id) opt
      where tx.organization_id=target_org and tx.side='credit' and tx.status='completed'
        and (transaction_filter is null or tx.id=transaction_filter)
        and (needle='' or strpos(public.qonto_identity(concat_ws(' ',tx.counterparty,tx.label,tx.reference,opt.source_title,opt.source_client,
          to_char(tx.settled_at at time zone 'Europe/Paris','DD/MM/YYYY'),to_char(tx.settled_at at time zone 'Europe/Paris','YYYY-MM-DD'),
          (tx.amount_cents::numeric/100)::numeric(20,2)::text)),needle)>0)
      order by same_amount desc,distance,tx.settled_at desc,tx.id offset greatest(0,page_offset) limit 26
    ) o;
    return jsonb_build_object('state','ready','options',options,'receipt',p.id,'amount',b.amount_cents);
  end if;
  if (confirmation->>'planned')::bigint is distinct from b.amount_cents or (confirmation->>'receipt')::uuid is distinct from p.id then
    raise exception 'L’échéance ou son règlement a changé. Actualisez la liste.'; end if;
  if t.amount_cents<>b.amount_cents then
    if confirmation->'acceptDifference' is distinct from 'true'::jsonb then
      raise exception 'Confirmez l’écart pour solder cette échéance au montant bancaire.'; end if;
    update public.maintenance_billing_periods set qonto_planned_amount_cents=b.amount_cents,amount_cents=t.amount_cents where id=b.id;
    if p.id is not null then update public.payments set amount_cents=t.amount_cents where id=p.id; end if;
  end if;
  -- Any stale or ineligible choice raises in 035 and rolls back both amounts.
  linked:=adetailing_bank_private.link_maintenance_payment(target_org,b.id,t.id,t.amount_cents,t.settled_at,
    t.remote_updated_at,(confirmation->>'sourceJob')::uuid,p.id,0);
  if linked->>'state' is distinct from 'linked' then raise exception 'Aucun rapprochement confirmé.'; end if;
  return linked;
end $$;
revoke all on function adetailing_bank_private.manual_maintenance_settlement(uuid,uuid,uuid,text,int,jsonb) from public,anon,authenticated,service_role;
grant execute on function adetailing_bank_private.manual_maintenance_settlement(uuid,uuid,uuid,text,int,jsonb) to authenticated;

create function public.manual_qonto_maintenance_settlement(target_org uuid,target_period uuid,
  transaction_filter uuid default null,search_query text default '',page_offset int default 0,confirmation jsonb default null)
returns jsonb language sql security invoker set search_path='' as $$
  select adetailing_bank_private.manual_maintenance_settlement($1,$2,$3,$4,$5,$6)
$$;
revoke all on function public.manual_qonto_maintenance_settlement(uuid,uuid,uuid,text,int,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.manual_qonto_maintenance_settlement(uuid,uuid,uuid,text,int,jsonb) to authenticated;
