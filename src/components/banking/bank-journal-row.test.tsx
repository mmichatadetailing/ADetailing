import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { BankJournalRow } from "./bank-journal-row";
import type { BankTransaction } from "@/lib/domain/banking";

const tx: BankTransaction = {
  id:"bank",remote_id:"qonto",account_name:"Principal",label:"Nettoyage",counterparty:"Camille",reference:"Exemple",amount_cents:4900,currency:"EUR",
  side:"credit",status:"completed",settled_at:"2026-09-16",emitted_at:"2026-09-15",operation_type:"transfer",reconciliation:"unmatched",
  created_entry:false,payment_id:null,expense_id:null,expense_month:null,ignored_reason:null,
};
it.each([
  [{side:"debit",posting_kind:"expense",reconciliation:"matched",automation_note:"Charge créée et réglée"}, "Charge réglée"],
  [{posting_kind:"service",reconciliation:"matched",automation_note:"Prestation terminée"}, "Prestation encaissée"],
  [{posting_kind:"bank_only",automation_note:"Homonymes"}, "Homonymes"],
  [{status:"reversed"}, "Annulée"],
  [{reconciliation_group_id:"group"}, "Historique regroupé"],
  [{}, "Historique importé"],
] as const)("affiche le statut métier sans répéter le traitement automatique : %s", (patch, label) => {
  const html = renderToStaticMarkup(<BankJournalRow tx={{...tx,...patch}} postingFrom="2026-10-01" />);
  expect(html).toContain(label);
  expect(html).not.toMatch(/Charge créée et réglée|Prestation terminée|Enregistré au journal bancaire/);
  expect(html).not.toMatch(/<button|<select|<input|À traiter|À valider/);
});
it("montre les pièces réelles et l’action seulement pour un crédit disponible", () => {
  const row = (patch: Partial<BankTransaction>) => renderToStaticMarkup(<BankJournalRow tx={{...tx,remote_updated_at:tx.settled_at!,...patch}} onDeclare={() => {}} />);
  expect(row({attachment_count:2})).toMatch(/2 pièces jointes Qonto/);
  expect(row({attachment_count:0})).toMatch(/Sans pièce jointe/);
  expect(row({})).toMatch(/Justificatifs non vérifiés/);
  expect(row({})).toContain("Déclarer une prestation");
  for (const patch of [{side:"debit"},{status:"pending"},{reconciliation:"matched",payment_id:"p"},{operation_type:"internal_transfer"},{label:"Remboursement"},{reconciliation_group_id:"g"}] as const)
    expect(row(patch)).not.toContain("Déclarer une prestation");
});
it("ouvre le choix d’entretien sur un crédit disponible ou une prestation automatique, jamais sur une sortie ou une échéance déjà liée", () => {
  const row = (patch:Partial<BankTransaction>)=>renderToStaticMarkup(<BankJournalRow tx={{...tx,remote_updated_at:tx.settled_at!,...patch}} onMaintenance={()=>{}}/>);
  expect(row({})).toContain("Associer à un entretien");
  expect(row({reconciliation:"matched",posting_kind:"service",payment_id:"auto",created_entry:true})).toContain("Associer à un entretien");
  for (const patch of [{reconciliation:"matched",posting_kind:"matched",payment_id:"p"},{side:"debit"},{status:"pending"},{currency:"USD"},
    {label:"Remboursement"},{operation_type:"internal_transfer"},{reconciliation_group_id:"group"},{reconciliation:"matched",posting_kind:"service",payment_id:"auto",created_entry:true,service_declared:true}] as const) expect(row(patch)).not.toContain("Associer à un entretien");
});
