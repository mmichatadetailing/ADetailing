-- No backfill. This audit marker is written only on an explicit reassignment.
-- It records the original job even if the bank later reverses its transaction.
alter table public.bank_transactions add column maintenance_reassignment jsonb;
create schema adetailing_bank_private;
revoke all on schema adetailing_bank_private from public,anon,authenticated,service_role;
grant usage on schema adetailing_bank_private to authenticated;

-- A linked receipt remains immutable. The only new allowed transition keeps
-- its ID, bank link, method, amount and date, and consumes the exact source
-- recorded by the manager-only operation below. A second move cannot qualify.
create or replace function public.protect_reconciled_payment() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from public.bank_transactions where payment_id=old.id) then
    if tg_op='DELETE' then raise exception 'Annulez le rapprochement Qonto avant de supprimer ce paiement.'; end if;
    if (new.organization_id,new.amount_cents,new.paid_at,new.invoice_id,new.intervention_id,new.maintenance_contract_id,new.maintenance_billing_period_id)
        is distinct from (old.organization_id,old.amount_cents,old.paid_at,old.invoice_id,old.intervention_id,old.maintenance_contract_id,old.maintenance_billing_period_id) then
      if not (old.intervention_id is not null and old.invoice_id is null and old.maintenance_contract_id is null and old.maintenance_billing_period_id is null
        and new.intervention_id is null and new.invoice_id is null and new.maintenance_billing_period_id is not null
        and (to_jsonb(new)-array['updated_at','intervention_id','maintenance_contract_id','maintenance_billing_period_id'])
          = (to_jsonb(old)-array['updated_at','intervention_id','maintenance_contract_id','maintenance_billing_period_id'])
        and exists(select 1 from public.bank_transactions t join public.maintenance_billing_periods b
          on b.id=new.maintenance_billing_period_id and b.organization_id=t.organization_id and b.contract_id=new.maintenance_contract_id
          where t.payment_id=old.id and t.organization_id=old.organization_id and t.reconciliation='matched' and t.created_entry
            and t.posting_kind='matched' and t.reconciled_by is not null and t.reconciliation_group_id is null
            and t.maintenance_reassignment @> jsonb_build_object('payment',old.id,'fromJob',old.intervention_id,'toPeriod',b.id,'actor',t.reconciled_by))) then
        raise exception 'Annulez le rapprochement Qonto avant de modifier ce paiement.';
      end if;
    end if;
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;

-- Shared by the picker and by the locked write. Only return business credits
-- of the exact amount, or an untouched, bank-generated shell (never a real job).
create function adetailing_bank_private.maintenance_credit_options(org uuid, amount bigint, allow_service boolean, only_tx uuid)
returns table(id uuid, settled_at timestamptz, version timestamptz, counterparty text, label text, reference text,
  source_job uuid, source_title text, source_client text)
language sql stable set search_path='' as $$
  select t.id,t.settled_at,t.remote_updated_at,t.counterparty,t.label,t.reference,j.id,j.title,
    coalesce(nullif(trim(sc.company),''),nullif(trim(concat_ws(' ',sc.first_name,sc.last_name)),''))
  from public.bank_transactions t
  left join public.payments p on p.id=t.payment_id and p.organization_id=t.organization_id
  left join public.interventions j on j.id=p.intervention_id and j.organization_id=t.organization_id
  left join public.clients sc on sc.id=j.client_id and sc.organization_id=j.organization_id
  where t.organization_id=org and (only_tx is null or t.id=only_tx)
    and t.side='credit' and t.status='completed' and t.currency='EUR' and t.amount_cents=amount and amount>0
    and t.settled_at<=now() and t.remote_updated_at is not null and t.reconciliation_group_id is null
    and t.expense_id is null and t.monthly_split_rule_id is null
    and t.operation_type not in ('internal_transfer','account_remuneration','atm','withdrawal','card')
    and public.qonto_identity(concat_ws(' ',t.operation_type,t.counterparty,t.label,t.reference))
      !~ '\m(virement interne|virement de compte a compte|transfert entre (nos|mes) comptes|apport|capital social|augmentation de capital|emprunt|pret|loan|dividendes?|retrait|withdrawal|compte courant (d |des )?associes?|remboursements?|refund|cashback|avoir fournisseur|avoir client|salaire|salary)\M'
    and (
      (t.reconciliation='unmatched' and t.payment_id is null and t.automated_at is null and not t.created_entry
        and not exists(select 1 from public.bank_transaction_drafts d where d.bank_transaction_id=t.id and (d.status<>'pending' or d.updated_at<>d.created_at)))
      or (allow_service and t.reconciliation='matched' and t.posting_kind='service' and t.created_entry
        and t.service_declared_by is null and t.reconciled_by is null and t.maintenance_reassignment is null
        and p.invoice_id is null and p.maintenance_billing_period_id is null and p.maintenance_contract_id is null
        and p.amount_cents=t.amount_cents and p.paid_at=t.settled_at and p.reference=t.remote_id
        and j.status='completed' and j.archived_at is null and j.invoice_id is null and j.quote_id is null and j.vehicle_id is null
        and j.maintenance_contract_id is null and j.created_by is null and j.updated_at=j.created_at
        and j.start_at=t.settled_at and j.end_at is null and coalesce(j.actual_duration_minutes,0)=0 and j.planned_duration_minutes=0
        and j.notes in ('Prestation créée automatiquement depuis un encaissement Qonto.','Prestation enregistrée depuis le journal Qonto.')
        and not exists(select 1 from public.payments other where other.intervention_id=j.id and other.id<>p.id)
        and not exists(select 1 from public.intervention_workers w where w.intervention_id=j.id)
        and not exists(select 1 from public.intervention_checklist_items ck where ck.intervention_id=j.id)
        and (select count(*)=1 and bool_and(i.organization_id=org and i.service_id is null and i.quantity=1
          and i.label=j.title and i.revenue_allocated_cents=t.amount_cents and i.created_at=j.created_at and i.updated_at=i.created_at)
          from public.intervention_items i where i.intervention_id=j.id)
      )
    )
$$;
revoke all on function adetailing_bank_private.maintenance_credit_options(uuid,bigint,boolean,uuid) from public,anon,authenticated,service_role;

-- With no transaction, read a bounded page. With one, revalidate the choice
-- and the two ends of the link under lock. Never create an additional service.
create function adetailing_bank_private.link_maintenance_payment(target_org uuid, target_period uuid,
  target_transaction uuid default null, expected_amount bigint default null, expected_settled_at timestamptz default null,
  expected_version timestamptz default null, expected_source_job uuid default null, expected_receipt uuid default null, page_offset int default 0)
returns jsonb language plpgsql security definer set search_path='' as $$
declare b public.maintenance_billing_periods%rowtype; t public.bank_transactions%rowtype; p public.payments%rowtype;
  actor_id uuid:=auth.uid(); option_row record; opts jsonb; enabled_connection boolean; method_name text; credit_receipt uuid;
begin
  if actor_id is null or not exists(select 1 from public.organization_members m where m.organization_id=target_org
    and m.profile_id=actor_id and m.active and m.role in ('admin','partner')) then raise exception 'Action réservée aux associés et administrateurs.'; end if;
  if target_transaction is not null then
    select * into t from public.bank_transactions where id=target_transaction and organization_id=target_org for update;
    if not found or (t.amount_cents,t.settled_at,t.remote_updated_at) is distinct from (expected_amount,expected_settled_at,expected_version) then
      raise exception 'Le mouvement bancaire a changé. Actualisez la liste.'; end if;
  end if;
  select (enabled and credentials_encrypted<>'') into enabled_connection from public.qonto_connections where organization_id=target_org for share;
  if enabled_connection is not true then
    if target_transaction is not null then raise exception 'Connectez ou réactivez Qonto depuis le journal bancaire.'; end if;
    return jsonb_build_object('state','offline','options','[]'::jsonb);
  end if;
  if target_transaction is not null then
    perform 1 from public.maintenance_contracts c join public.maintenance_billing_periods bp
      on bp.contract_id=c.id and bp.organization_id=c.organization_id
      where bp.id=target_period and c.organization_id=target_org for share of c for update of bp;
  end if;
  select bp.* into b from public.maintenance_billing_periods bp join public.maintenance_contracts c on c.id=bp.contract_id
    and c.organization_id=bp.organization_id and c.archived_at is null where bp.organization_id=target_org and bp.id=target_period and bp.status in ('paid','due');
  if not found then raise exception 'Échéance introuvable, annulée ou archivée.'; end if;
  if target_transaction is null then
    select * into p from public.payments where organization_id=target_org and maintenance_billing_period_id=b.id;
  else
    select * into p from public.payments where organization_id=target_org and maintenance_billing_period_id=b.id for update;
  end if;
  if target_transaction is not null and t.reconciliation='matched' and t.status='completed' and t.payment_id=p.id and b.status='paid' then
    return jsonb_build_object('state','linked'); end if;
  if (b.status='paid') is distinct from (p.id is not null) or (p.id is not null and (p.amount_cents<>b.amount_cents
    or public.qonto_identity(p.method) ~ '^(en )?(especes?|liquides?|cash)$'
    or exists(select 1 from public.bank_transactions where payment_id=p.id)
    or exists(select 1 from public.bank_reconciliation_groups where payment_id=p.id))) then
    raise exception 'Cette échéance a déjà un règlement incompatible ou rattaché.'; end if;
  if target_transaction is null then
    select coalesce(jsonb_agg(to_jsonb(o) order by o.distance,o.settled_at desc,o.id),'[]'::jsonb) into opts from (
      select opt.*, abs((opt.settled_at at time zone 'Europe/Paris')::date-coalesce((p.paid_at at time zone 'Europe/Paris')::date,b.due_on)) distance
      from adetailing_bank_private.maintenance_credit_options(target_org,b.amount_cents,p.id is null,null) opt
      order by distance,opt.settled_at desc,opt.id offset greatest(0,page_offset) limit 26
    ) o;
    return jsonb_build_object('state','ready','options',opts,'receipt',p.id,'amount',b.amount_cents);
  end if;
  if expected_amount is distinct from b.amount_cents or expected_receipt is distinct from p.id then
    raise exception 'Le règlement de cette échéance a changé. Actualisez la liste.'; end if;
  if expected_source_job is not null then
    perform 1 from public.interventions where id=expected_source_job and organization_id=target_org for update;
    perform 1 from public.intervention_items where intervention_id=expected_source_job and organization_id=target_org for share;
    perform 1 from public.payments where id=t.payment_id and organization_id=target_org for update;
  end if;
  select * into option_row from adetailing_bank_private.maintenance_credit_options(target_org,b.amount_cents,p.id is null,t.id);
  if not found or option_row.source_job is distinct from expected_source_job then
    raise exception 'Ce mouvement n’est plus disponible pour cette échéance. Aucun paiement ajouté.'; end if;
  if option_row.source_job is not null then
    update public.bank_transactions set posting_kind='matched',reconciled_by=actor_id,reconciled_at=now(),
      maintenance_reassignment=jsonb_build_object('payment',payment_id,'fromJob',option_row.source_job,'toPeriod',b.id,'actor',actor_id,'at',now()),
      automation_note='Paiement de la prestation automatique réaffecté à un entretien.' where id=t.id;
    update public.payments set intervention_id=null,maintenance_contract_id=b.contract_id,maintenance_billing_period_id=b.id
      where id=t.payment_id and organization_id=target_org returning method into strict method_name;
    update public.maintenance_billing_periods set status='paid',paid_at=t.settled_at,payment_method=method_name where id=b.id;
    update public.interventions set status='cancelled' where id=option_row.source_job and organization_id=target_org;
  else
    perform public.reconcile_bank_transaction(t.id,case when p.id is null then 'maintenance' else 'payment' end,coalesce(p.id,b.id));
    if p.id is null and t.operation_type not in ('transfer','income') then
      method_name:=case when t.operation_type in ('check','cheque') then 'Chèque Qonto' else 'Encaissement Qonto' end;
      select payment_id into strict credit_receipt from public.bank_transactions where id=t.id;
      update public.payments set method=method_name where id=credit_receipt;
      update public.maintenance_billing_periods set payment_method=method_name where id=b.id;
    end if;
    update public.bank_transactions set posting_kind='matched',automated_at=now(),reconciled_by=actor_id,reconciled_at=now(),
      automation_note='Règlement rattaché manuellement à une échéance d’entretien.' where id=t.id;
  end if;
  return jsonb_build_object('state','linked');
end $$;
revoke all on function adetailing_bank_private.link_maintenance_payment(uuid,uuid,uuid,bigint,timestamptz,timestamptz,uuid,uuid,int) from public,anon,authenticated,service_role;
grant execute on function adetailing_bank_private.link_maintenance_payment(uuid,uuid,uuid,bigint,timestamptz,timestamptz,uuid,uuid,int) to authenticated;

-- Use the manager's real session so existing business/employee triggers apply.
-- The public API wrapper has no elevated privileges; the implementation checks
-- active membership against auth.uid(), including for direct PostgREST calls.
create function public.link_qonto_maintenance_payment(target_org uuid, target_period uuid,
  target_transaction uuid default null, expected_amount bigint default null, expected_settled_at timestamptz default null,
  expected_version timestamptz default null, expected_source_job uuid default null, expected_receipt uuid default null, page_offset int default 0)
returns jsonb language sql security invoker set search_path='' as $$
  select adetailing_bank_private.link_maintenance_payment($1,$2,$3,$4,$5,$6,$7,$8,$9)
$$;
revoke all on function public.link_qonto_maintenance_payment(uuid,uuid,uuid,bigint,timestamptz,timestamptz,uuid,uuid,int) from public,anon,authenticated,service_role;
grant execute on function public.link_qonto_maintenance_payment(uuid,uuid,uuid,bigint,timestamptz,timestamptz,uuid,uuid,int) to authenticated;
