import type { SupabaseClient } from "@supabase/supabase-js";
import type { BankCandidate, BankTransaction } from "@/lib/domain/banking";
import { bankDate, maintenancePayerKey } from "@/lib/domain/banking";
import { historicalRecurringPayment, isCashPaymentMethod } from "@/lib/domain/expense-ledger";
import { isInternalLedgerHistory } from "@/lib/domain/ledger-history";
import { projectedExpensesForMonth, expenseOccurrenceDateKey } from "@/lib/domain/calculations";
import { readAllPages } from "@/lib/supabase/pagination";
import type { BankDraft } from "@/lib/domain/bank-drafts";

type Row = Record<string, unknown>;
export async function qontoContext(db: SupabaseClient, org: string) {
  const tables = ["payments", "expenses", "clients", "interventions", "intervention_items", "invoices", "maintenance_contracts", "maintenance_billing_periods", "bank_transactions", "expense_settlements", "bank_reconciliation_groups", "bank_transaction_drafts"] as const;
  const entries = await Promise.all(tables.map(async (table) => [table, await readAllPages<Row>(async (from, to) => {
    const result = await db.from(table).select("*").eq("organization_id", org).order("id").range(from, to);
    if (result.error) throw new Error("Données bancaires indisponibles. Vérifiez que la migration Qonto est appliquée.");
    return { data: result.data as Row[], error: null };
  })] as const));
  const rows = Object.fromEntries(entries) as Record<typeof tables[number], Row[]>;
  const clients = new Map(rows.clients.map((client) => [String(client.id), [client.company, `${client.first_name ?? ""} ${client.last_name ?? ""}`.trim(), `${client.last_name ?? ""} ${client.first_name ?? ""}`.trim()].filter(Boolean).map(String)]));
  const jobs = new Map(rows.interventions.map((job) => [String(job.id), job]));
  const invoices = new Map(rows.invoices.map((inv) => [String(inv.id), inv]));
  const contracts = new Map(rows.maintenance_contracts.map((contract) => [String(contract.id), contract]));
  const targets: BankCandidate[] = [];
  const groups = new Map(rows.bank_reconciliation_groups.map((group) => [group.id, group]));
  const groupSizes = new Map<unknown, number>();
  for (const transaction of rows.bank_transactions) if (transaction.reconciliation_group_id) groupSizes.set(transaction.reconciliation_group_id, (groupSizes.get(transaction.reconciliation_group_id) ?? 0) + 1);
  const transactions = rows.bank_transactions.map((transaction) => {
    const group = groups.get(transaction.reconciliation_group_id);
    return { ...transaction, payment_id: transaction.payment_id ?? group?.payment_id ?? null, expense_id: transaction.expense_id ?? group?.expense_id ?? null, expense_month: transaction.expense_month ?? group?.expense_month ?? null,
      group_size: group ? groupSizes.get(group.id) : undefined, group_note: group ? String(group.note) : undefined };
  }) as unknown as BankTransaction[];
  const linked = new Set(transactions.filter((tx) => tx.payment_id).map((tx) => tx.payment_id));
  const periods = new Map(rows.maintenance_billing_periods.map(period => [String(period.id), period]));
  const receipts = new Map(rows.payments.map(payment => [String(payment.id), payment]));
  const periodReceipts = new Set(rows.payments.map(payment => payment.maintenance_billing_period_id).filter(Boolean));
  const payerOwners = new Map<string, Set<string>>();
  for (const tx of transactions) {
    if (tx.reconciliation !== "matched" || tx.status !== "completed" || tx.currency !== "EUR" || !tx.payment_id || tx.reconciliation_group_id) continue;
    const payer = maintenancePayerKey(tx);
    const payment = receipts.get(tx.payment_id);
    const period = periods.get(String(payment?.maintenance_billing_period_id));
    if (!payer || !period || !payment || period.status !== "paid" || payment.maintenance_contract_id !== period.contract_id
      || isCashPaymentMethod(String(payment.method ?? "")) || Number(payment.amount_cents) !== tx.amount_cents) continue;
    const owners = payerOwners.get(payer) ?? new Set<string>();
    owners.add(String(period.contract_id));
    payerOwners.set(payer, owners);
  }
  const contractPayers = new Map<string, string[]>();
  for (const [payer, owners] of payerOwners) if (owners.size === 1) {
    for (const id of owners) contractPayers.set(id, [...(contractPayers.get(id) ?? []), payer]);
  }
  const clientNames = (id: unknown) => clients.get(String(id)) ?? [];
  for (const payment of rows.payments) {
    if (linked.has(String(payment.id)) || isCashPaymentMethod(String(payment.method ?? ""))) continue;
    const job = jobs.get(String(payment.intervention_id));
    const invoice = invoices.get(String(payment.invoice_id));
    const contract = contracts.get(String(payment.maintenance_contract_id));
    if (payment.maintenance_billing_period_id && (!contract || contract.archived_at
      || periods.get(String(payment.maintenance_billing_period_id))?.status !== "paid")) continue;
    const clientId = job?.client_id ?? invoice?.client_id ?? contract?.client_id;
    const names = clientNames(clientId);
    targets.push({ key: `payment:${payment.id}`, kind: "payment", id: String(payment.id), clientId: clientId ? String(clientId) : undefined, documentReference: String(payment.reference ?? ""), label: `Paiement existant · ${names[0] ?? "Client"} · ${contract?.title ?? job?.title ?? invoice?.number ?? "Encaissement"}`, identities: [...names, String(invoice?.number ?? ""), String(payment.reference ?? "")], amount: Number(payment.amount_cents), date: String(payment.paid_at), historicalEligible: bankDate(String(payment.paid_at)) <= bankDate(new Date().toISOString()),
      ...(contract && payment.maintenance_billing_period_id ? { maintenancePeriodId: String(payment.maintenance_billing_period_id), maintenancePayers: contractPayers.get(String(contract.id)) } : {}) });
  }
  const paidFor = (key: string, id: unknown) => rows.payments.filter((payment) => payment[key] === id).reduce((sum, payment) => sum + Number(payment.amount_cents), 0);
  for (const job of rows.interventions.filter((job) => !job.archived_at && job.status === "completed" && !job.maintenance_contract_id && !job.invoice_id)) {
    const amount = rows.intervention_items.filter((item) => item.intervention_id === job.id).reduce((sum, item) => sum + Number(item.revenue_allocated_cents), 0) - paidFor("intervention_id", job.id);
    if (amount > 0) targets.push({ key: `intervention:${job.id}`, kind: "intervention", id: String(job.id), clientId: String(job.client_id), label: `Encaisser la prestation · ${clientNames(job.client_id)[0] ?? ""} · ${job.title}`, identities: clientNames(job.client_id), amount, date: String(job.start_at ?? job.created_at) });
  }
  for (const invoice of rows.invoices.filter((invoice) => !invoice.archived_at && invoice.payment_status !== "paid" && !["cancelled", "credit_note"].includes(String(invoice.status)))) {
    const linkedJobs = new Set(rows.interventions.filter((job) => job.invoice_id === invoice.id).map((job) => job.id));
    const alreadyPaid = rows.payments.filter((payment) => payment.invoice_id === invoice.id || linkedJobs.has(payment.intervention_id)).reduce((sum, payment) => sum + Number(payment.amount_cents), 0);
    const amount = Number(invoice.total_including_tax_cents) - alreadyPaid;
    if (amount > 0) targets.push({ key: `invoice:${invoice.id}`, kind: "invoice", id: String(invoice.id), clientId: String(invoice.client_id), documentReference: String(invoice.number ?? ""), label: `Encaisser la facture · ${invoice.number} · ${clientNames(invoice.client_id)[0] ?? ""}`, identities: [...clientNames(invoice.client_id), String(invoice.number)], amount, date: String(invoice.due_at ?? invoice.issued_at) });
  }
  for (const period of rows.maintenance_billing_periods.filter((period) => period.status === "due")) {
    const contract = contracts.get(String(period.contract_id));
    if (!contract || contract.archived_at || periodReceipts.has(period.id)) continue;
    targets.push({ key: `maintenance:${period.id}`, kind: "maintenance", id: String(period.id), maintenancePeriodId: String(period.id), maintenancePayers: contractPayers.get(String(contract.id)), clientId: String(contract.client_id), label: `Encaisser l’entretien · ${clientNames(contract.client_id)[0] ?? ""} · échéance ${period.due_on}`, identities: clientNames(contract.client_id), amount: Number(period.amount_cents), date: String(period.due_on) });
  }
  // A cash purchase cannot be the bank debit, even for the same supplier,
  // day and amount. Don't offer it to either live or historical matching.
  // Learned monthly series are resolved under lock by bank account, payee and
  // payment channel. A generic name/amount match must not claim them first.
  // A successor written by a user is once again an explicit register tariff.
  const expenses = rows.expenses.filter((expense) => !expense.archived_at && !(expense.recurrence === "monthly" && expense.qonto_recurrence_key)
    && !(expense.recurrence === "one_off" && expense.paid && isCashPaymentMethod(String(expense.payment_method ?? "")))).map((expense) => ({
    id: String(expense.id), date: String(expense.expense_date), endsAt: expense.ends_on ? String(expense.ends_on) : undefined, seriesId: expense.series_id ? String(expense.series_id) : undefined,
    amountIncludingTax: Number(expense.amount_including_tax_cents), recurrence: String(expense.recurrence) as "monthly" | "annual" | "one_off", paid: Boolean(expense.paid),
    paidAt: expense.paid_at ? String(expense.paid_at) : undefined, paymentMethod: expense.payment_method ? String(expense.payment_method) : undefined,
    legacyRow: expense.legacy_row == null ? undefined : Number(expense.legacy_row), legacyId: expense.legacy_id ? String(expense.legacy_id) : undefined,
    settlements: rows.expense_settlements.filter((entry) => entry.expense_id === expense.id).map((entry) => ({ id: String(entry.id), month: String(entry.period_month).slice(0, 7), amount: Number(entry.amount_cents), paidAt: bankDate(String(entry.paid_at)), bankTransactionId: String(entry.bank_transaction_id) })),
    supplier: String(expense.supplier ?? ""), description: String(expense.description),
  }));
  const months = new Set<string>();
  for (const expense of expenses.filter((expense) => expense.recurrence === "one_off" && expense.paid)) months.add(expense.date.slice(0, 7));
  for (const tx of transactions.filter((tx) => tx.reconciliation === "unmatched" && tx.side === "debit")) {
    const day = bankDate(tx.settled_at ?? tx.emitted_at);
    for (const delta of [-1, 0, 1]) { const date = new Date(`${day.slice(0, 7)}-15T12:00:00Z`); date.setUTCMonth(date.getUTCMonth() + delta); months.add(date.toISOString().slice(0, 7)); }
  }
  for (const month of months) for (const expense of projectedExpensesForMonth(expenses, month)) {
    if (rows.expense_settlements.some((entry) => entry.expense_id === expense.id && String(entry.period_month).slice(0, 7) === month)) continue;
    const date = expenseOccurrenceDateKey(expense, month)!;
    const legacy = historicalRecurringPayment(expense);
    if (legacy?.month === month && isCashPaymentMethod(expense.paymentMethod)) continue;
    const paidDate = expense.recurrence === "one_off" && expense.paidAt ? bankDate(expense.paidAt) : legacy?.month === month ? legacy.day : date;
    const recordedExpenseOccurrence = expense.paid && (expense.recurrence === "one_off" || legacy?.month === month);
    const historicalEligible = expense.paid && paidDate <= bankDate(new Date().toISOString()) && (!isInternalLedgerHistory(paidDate) || recordedExpenseOccurrence);
    targets.push({ key: `expense:${expense.id}:${month}`, kind: "expense", id: expense.id, month, label: `Charge · ${expense.supplier || expense.description} · ${expense.description} · ${month}`, identities: [expense.supplier, expense.description], amount: expense.amountIncludingTax, date: paidDate, historicalEligible, recordedExpenseOccurrence, recurringSupplier: expense.recurrence === "one_off" ? undefined : expense.supplier });
  }
  const transactionById = new Map(transactions.map((transaction) => [transaction.id, transaction]));
  const drafts = rows.bank_transaction_drafts.flatMap((draft) => {
    const transaction = transactionById.get(String(draft.bank_transaction_id));
    return transaction ? [{ ...draft, transaction } as unknown as BankDraft] : [];
  });
  // Keep unresolved dossiers as blockers even when they cannot be matched by amount/date.
  const blockers = [
    ...rows.interventions.filter((job) => !job.archived_at && !["completed", "cancelled"].includes(String(job.status)))
      .map((job) => ({ side: "credit" as const, identities: clientNames(job.client_id) })),
    ...rows.maintenance_contracts.filter((contract) => !contract.archived_at && rows.maintenance_billing_periods.some((p) => p.contract_id === contract.id && p.status === "due"))
      .map((contract) => ({ side: "credit" as const, identities: clientNames(contract.client_id) })),
  ];
  return { transactions, candidates: targets, drafts, blockers,
    clients: rows.clients.filter((client) => !client.archived_at).map((client) => ({ id: String(client.id), names: clientNames(client.id) })),
  };
}
