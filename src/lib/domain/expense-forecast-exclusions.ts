import type { Expense } from "./types";

const settingKey = "excluded_expense_occurrences_v1";
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const monthKey = /^\d{4}-(0[1-9]|1[0-2])$/;

/** An explicit exception is for one obligation of one series, never a change
 * to the tariff, to the bank matcher or to evidence in the payment register. */
export function withExpenseForecastExclusions(expenses: Expense[], organizationSettings: Record<string, unknown>[]): Expense[] {
  const entries = organizationSettings.find(row => row.key === settingKey && row.location_id === null)?.value;
  if (!Array.isArray(entries) || !entries.length) return expenses;
  const bySeries = new Map<string, Set<string>>();
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const { seriesId, month } = entry;
    if (typeof seriesId !== "string" || !uuid.test(seriesId) || typeof month !== "string" || !monthKey.test(month)) continue;
    const key = seriesId.toLowerCase();
    const months = bySeries.get(key) ?? new Set<string>();
    months.add(month);
    bySeries.set(key, months);
  }
  return expenses.map(expense => {
    const months = bySeries.get(expense.seriesId ?? expense.id);
    return months ? { ...expense, excludedForecastMonths: [...months] } : expense;
  });
}
