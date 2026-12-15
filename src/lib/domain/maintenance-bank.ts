import type { BankTransaction } from "./banking";
import { bankDate } from "./banking";
import { isCashPaymentMethod } from "./expense-ledger";
import { bankFlow } from "./qonto-finance";
import type { AppData } from "./types";
import { normalizeText } from "@/lib/utils";

/** Public projection for the maintenance picker; no credentials or other accounts' data. */
export interface MaintenanceCredit {
  id: string;
  amount_cents: number;
  settled_at: string;
  version: string;
  counterparty: string;
  label: string;
  reference: string;
  source_job: string | null;
  source_title: string | null;
  source_client: string | null;
}

export type MaintenanceCredits =
  | { state: "offline" }
  | { state: "ready"; options: MaintenanceCredit[]; receipt: string | null; amount: number; hasMore: boolean };

export const maintenanceCreditPageSize = 25;

export interface MaintenanceLinkTarget { id: string; client: string; contract: string; dueOn: string; amount: number }

/** A journal shortcut only. The database checks the selected pair again before showing it and under lock on write. */
export function canPickMaintenance(tx: BankTransaction) {
  const flow = bankFlow(tx);
  if (tx.side !== "credit" || tx.currency !== "EUR" || !tx.remote_updated_at || !tx.settled_at || Date.parse(tx.settled_at) > Date.now()
    || tx.status !== "completed" || tx.amount_cents <= 0 || tx.expense_id || tx.monthly_split_rule_id || tx.reconciliation_group_id
    || (flow !== "receipt" && flow !== "unallocated") || /\b(salaire|salary)\b/.test(normalizeText([tx.counterparty,tx.label,tx.reference].join(" ")))) return false;
  return tx.reconciliation === "unmatched" ? !tx.payment_id && !tx.created_entry && !tx.automated_at
    : tx.reconciliation === "matched" && tx.posting_kind === "service" && tx.created_entry && Boolean(tx.payment_id) && !tx.service_declared && !tx.service_declared_by;
}

export function journalMaintenanceTargets(tx: BankTransaction, ledger: Pick<AppData,"maintenanceBillingPeriods"|"maintenanceContracts"|"payments"|"clients">) {
  const contracts = new Map(ledger.maintenanceContracts.filter(c => !c.archivedAt).map(c => [c.id,c]));
  const clients = new Map(ledger.clients.map(c => [c.id,c.company || [c.firstName,c.lastName].filter(Boolean).join(" ")]));
  const receipts = new Map(ledger.payments.filter(p => p.maintenanceBillingPeriodId).map(p => [p.maintenanceBillingPeriodId,p]));
  const day = Date.parse(bankDate(tx.settled_at || tx.emitted_at));
  return ledger.maintenanceBillingPeriods.flatMap(period => {
    const c = contracts.get(period.contractId), receipt = receipts.get(period.id);
    if (!c || period.status === "cancelled" || (period.status === "paid") !== Boolean(receipt) || receipt?.bankLinked
      || (receipt && (tx.payment_id || receipt.amount !== period.amount || isCashPaymentMethod(receipt.method)))) return [];
    return [{id:period.id, client:clients.get(c.clientId) || "Client inconnu", contract:c.title, dueOn:period.dueOn, amount:period.amount}];
  }).sort((a,b) => Number(b.amount === tx.amount_cents)-Number(a.amount === tx.amount_cents)
    || Math.abs(Date.parse(a.dueOn)-day)-Math.abs(Date.parse(b.dueOn)-day) || a.id.localeCompare(b.id));
}
