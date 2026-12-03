import { describe, expect, it } from "vitest";
import { expenseForecast, expenseMonthSummary, recurringExpenseMetrics } from "./calculations";
import { dashboardExpenses } from "./dashboard-expenses";
import { withExpenseForecastExclusions } from "./expense-forecast-exclusions";
import type { Expense } from "./types";

const series = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const month = "2024-04";
const setting = (value: unknown) => ({ key: "excluded_expense_occurrences_v1", location_id: null, value });
const selection = setting([{ seriesId: series, month }]);
function tariff(id: string, changes: Partial<Expense> = {}): Expense {
  return { id, organizationId: "org", locationId: "site", createdAt: "2023-01-01", updatedAt: "2023-01-01",
    date: "2023-04-04", allocatedMonth: "2023-04", supplier: "Bureau", description: "Forfait", category: "Services",
    recurrence: "monthly", family: "fixed", paid: true, amountIncludingTax: 1000, amountExcludingTax: 1000,
    vatAmount: 0, vatRecoverable: false, ...changes };
}
describe("exceptions ponctuelles du prévisionnel", () => {
  it.each(["monthly", "annual"] as const)("retire une seule échéance %s sans changer le contrat ni une autre charge identique", recurrence => {
    const raw = [tariff(series, { recurrence }), tariff(other, { recurrence })];
    const expenses = withExpenseForecastExclusions(raw, [selection]);
    expect(dashboardExpenses(expenses, [month], "2024-12-01").outstanding.lines.map(l => l.expense.id)).toEqual([other]);
    expect(expenseMonthSummary(expenses, month).total).toBe(1000);
    expect(expenseForecast(expenses, month, 1)[0]?.total).toBe(1000);
    expect(expenseMonthSummary(expenses, "2024-05").total).toBe(recurrence === "monthly" ? 2000 : 0);
    for (const untouched of ["2023-04", "2025-04"]) expect(expenseMonthSummary(expenses, untouched).total).toBe(2000);
    expect(recurringExpenseMetrics(expenses, month)).toEqual(recurringExpenseMetrics(raw, month));
    expect(dashboardExpenses(expenses, [month], "2024-12-01").paid.total).toBe(0);
    expect(raw[0]).not.toHaveProperty("excludedForecastMonths");
    expect(expenseMonthSummary(withExpenseForecastExclusions(raw, []), month).total).toBe(2000);
  });

  it("conserve un paiement tardif sur un ancien tarif dans son vrai mois de règlement", () => {
    const expenses = withExpenseForecastExclusions([
      tariff(series, { seriesId: series, endsAt: "2024-04-02", settlements: [
        { id: "s", bankTransactionId: "b", month, paidAt: "2024-05-04", amount: 800 },
      ] }),
      tariff(other, { seriesId: series, date: "2024-04-03", amountIncludingTax: 1200 }),
      tariff("caisse", { date: "2024-04-12", recurrence: "one_off", paymentMethod: "Espèces", amountIncludingTax: 350 }),
    ], [selection]);
    const april = dashboardExpenses(expenses, [month], "2024-04-30");
    expect(april.outstanding.total).toBe(0);
    expect(april.paid).toMatchObject({ cash: 350, total: 350 });
    const may = dashboardExpenses(expenses, ["2024-05"], "2024-05-05");
    expect(may.paid.lines).toHaveLength(1);
    expect(may.paid.total).toBe(800);
    expect(may.outstanding.total).toBe(1200);
    expect(expenseMonthSummary(expenses, month, new Date("2024-05-05T12:00:00Z"))).toMatchObject({ total: 1150, paid: 1150, due: 0 });
  });

  it("ignore les paramètres absents, locaux ou invalides et déduplique les mois", () => {
    const raw = [tariff(series)];
    for (const rows of [[], [{ ...selection, location_id: "autre" }], [setting("2024")],
      [setting([null, { seriesId: series, month: "2024" }, { seriesId: "*", month }, { seriesId: series, month: "2024-13" }])]]) {
      expect(withExpenseForecastExclusions(raw, rows)).toEqual(raw);
    }
    expect(withExpenseForecastExclusions(raw, [setting([{ seriesId: series, month }, { seriesId: series, month }])])[0]?.excludedForecastMonths).toEqual([month]);
  });
});
