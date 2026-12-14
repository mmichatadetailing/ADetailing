import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { qontoContext } from "./qonto-context";
type Row = Record<string, unknown>;
function database(rows: Record<string, Row[]>) {
  return { from: (table: string) => {
    const query = { select: () => query, eq: () => query, order: () => query, range: async (from: number, to: number) => ({ data: (rows[table] ?? []).slice(from, to + 1), error: null }) };
    return query;
  } } as unknown as SupabaseClient;
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-05T12:00:00Z")); });
afterEach(() => vi.useRealTimers());
it("apprend un payeur pour un seul contrat à partir d’un encaissement lié, sans confondre visites, espèces ou payeur partagé", async () => {
  const contract={id:"a",client_id:"client"};
  const period={id:"old",contract_id:"a",status:"paid",amount_cents:5000};
  const p={id:"p",maintenance_contract_id:"a",maintenance_billing_period_id:"old",method:"Virement",amount_cents:5000};
  const b={id:"b",account_id:"iban-id",side:"credit",currency:"EUR",status:"completed",reconciliation:"matched",
    operation_type:"transfer",counterparty:"Société payeuse",payment_id:"p",amount_cents:5000};
  const rows={maintenance_contracts:[contract],maintenance_billing_periods:[period,{...period,id:"new",status:"due",due_on:"2026-11-02"}],
    interventions:[{id:"visit",maintenance_contract_id:"a",status:"completed"}],payments:[p],bank_transactions:[b]};
  const first=await qontoContext(database(rows),"org");
  expect(first.candidates.map(c=>[c.kind,c.id,c.maintenancePayers])).toEqual([["maintenance","new",[JSON.stringify(["iban-id","societe payeuse"])]]]);
  const shared=await qontoContext(database({...rows,maintenance_contracts:[contract,{...contract,id:"other"}],
    maintenance_billing_periods:[...rows.maintenance_billing_periods,{...period,id:"other-old",contract_id:"other"}],
    payments:[p,{...p,id:"p2",maintenance_contract_id:"other",maintenance_billing_period_id:"other-old"}],bank_transactions:[b,{...b,id:"b2",payment_id:"p2"}]}),"org");
  expect(shared.candidates[0]?.maintenancePayers).toBeUndefined();
  const paid=await qontoContext(database({...rows,maintenance_billing_periods:[period,{...period,id:"cash"}],payments:[p,{...p,id:"cash-payment",maintenance_billing_period_id:"cash",method:"Espèces"}]}),"org");
  expect(paid.candidates).toHaveLength(0);
});
it("ne propose que les factures actives non soldées ; un paiement antérieur reste rapprochable", async () => {
  const invoice = {status:"issued", client_id:"client", total_including_tax_cents:8000, issued_at:"2026-08-01"};
  const result = await qontoContext(database({
    invoices:[{...invoice,id:"paid",payment_status:"paid"},{...invoice,id:"partial",payment_status:"partial"},
      {...invoice,id:"credit",status:"credit_note",payment_status:"unpaid"},{...invoice,id:"void",status:"cancelled",payment_status:"unpaid"}],
    payments:[{id:"receipt",invoice_id:"partial",amount_cents:1500,method:"Virement",paid_at:"2026-08-02"}],
  }),"org");
  expect(result.candidates.map(c=>[c.kind,c.id,c.amount])).toEqual([["payment","receipt",1500],["invoice","partial",6500]]);
});
it("réserve la charge apprise au rapprochement par compte, sans masquer un tarif ressaisi par un associé", async () => {
  const expense = {series_id:"s", expense_date:"2026-09-15", recurrence:"monthly", supplier:"Atlas", amount_including_tax_cents:2900};
  const result = await qontoContext(database({
    expenses:[{...expense,id:"apprise",ends_on:"2026-10-14",qonto_recurrence_key:"opaque"},
      {...expense,id:"revision",expense_date:"2026-10-15",supplier:"Nouvel Atlas"}],
    bank_transactions:[{id:"b",side:"debit",reconciliation:"unmatched",settled_at:"2026-10-15T12:00:00Z"}],
  }),"org");
  expect(result.candidates.some(c=>c.id==="apprise")).toBe(false);
  expect(result.candidates.find(c=>c.id==="revision" && c.month==="2026-10")).toMatchObject({recurringSupplier:"Nouvel Atlas"});
});
it("une prestation déjà encaissée en espèces ne fournit pas un candidat pour le crédit bancaire", async () => {
  const p={intervention_id:"job",amount_cents:11000,paid_at:"2026-06-20"};
  const result=await qontoContext(database({payments:[{...p,id:"cash",method:"Espèces"},{...p,id:"transfer",method:"Virement"}],
    interventions:[{id:"job",client_id:"client",status:"completed"}],clients:[{id:"client",last_name:"Martin"}]}),"org");
  expect(result.candidates.map(c=>[c.kind,c.id,c.clientId])).toEqual([["payment","transfer","client"]]);
});
it("retrouve la cible commune des mouvements groupés et ne la propose plus au rapprochement", async () => {
  const result = await qontoContext(database({
    payments: [{ id: "payment", intervention_id: "job", amount_cents: 11000, paid_at: "2026-09-15" }],
    bank_reconciliation_groups: [{ id: "group", payment_id: "payment", note: "Deux virements" }],
    bank_transactions: [{ id: "a", reconciliation_group_id: "group" }, { id: "b", reconciliation_group_id: "group" }],
  }), "org");
  expect(result.candidates.some((candidate) => candidate.id === "payment")).toBe(false);
  expect(result.transactions[0]).toMatchObject({ payment_id: "payment", reconciliation_group_id: "group", group_size: 2, group_note: "Deux virements" });
});
it("avant le 24 juin, une simple prévision ne devient pas une charge réglée par la reprise bancaire", async () => {
  const charge={expense_date:"2026-06-15",amount_including_tax_cents:11000,recurrence:"monthly",paid:true,supplier:"Exemple",description:"Abonnement"};
  const result=await qontoContext(database({expenses:[{...charge,id:"forecast"},{...charge,id:"registered",legacy_row:4},{...charge,id:"cash",legacy_row:5,payment_method:"Espèces"}],
    bank_transactions:[{id:"b",side:"debit",reconciliation:"unmatched",settled_at:"2026-06-15"}]}),"org");
  const june=result.candidates.filter(c=>c.month==="2026-06");
  expect(june.find(c=>c.id==="forecast")?.historicalEligible).toBe(false);
  expect(june.find(c=>c.id==="registered")?.historicalEligible).toBe(true);
  expect(june.some(c=>c.id==="cash")).toBe(false);
});
it("distingue les charges déjà payées des charges non payées pour le regroupement historique", async () => {
  const result = await qontoContext(database({
    expenses: [{ id: "paid", expense_date: "2026-09-15", paid: true, paid_at: "2026-09-17", recurrence: "one_off", amount_including_tax_cents: 11000 }, { id: "unpaid", expense_date: "2026-09-15", paid: false, recurrence: "one_off", amount_including_tax_cents: 11000 }],
    bank_transactions: [{ id: "a", side: "debit", reconciliation: "unmatched", settled_at: "2026-09-15T12:00:00Z" }],
  }), "org");
  expect(result.candidates.find((candidate) => candidate.id === "paid")).toMatchObject({ historicalEligible: true, date: "2026-09-17" });
  expect(result.candidates.find((candidate) => candidate.id === "unpaid")).toMatchObject({ historicalEligible: false });
});
it("ne rapproche pas une dépense en liquide même si le fournisseur, le montant et la date correspondent", async () => {
  const expense = {expense_date:"2026-09-15", paid:true, recurrence:"one_off", supplier:"Même magasin", amount_including_tax_cents:3000};
  const result = await qontoContext(database({
    expenses:[{...expense,id:"cash",payment_method:"Espèces"},{...expense,id:"unknown",payment_method:null}],
    bank_transactions:[{id:"debit",side:"debit",counterparty:"Même magasin",amount_cents:3000,reconciliation:"unmatched",settled_at:"2026-09-15T12:00:00Z"}],
  }),"org");
  expect(result.candidates.map((candidate) => candidate.id)).toEqual(["unknown"]);
});
