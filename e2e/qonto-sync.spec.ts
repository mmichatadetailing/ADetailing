import { expect, test, type Page } from "@playwright/test";
import { resolve } from "node:path";

const company = "10000000-0000-4000-8000-000000000002";
let bundle: string;
test.beforeAll(async () => {
  const { build } = await import("vite");
  const out = await build({
    configFile: false, publicDir: false, logLevel: "error", resolve: { alias: { "@": resolve("src") } },
    plugins: [{
      name: "test-router", enforce: "pre",
      resolveId: id => id === "next/navigation" ? "\0router" : null,
      load: id => id === "\0router" ? "export const useRouter = () => ({});" : null,
    }],
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"), "process.env": "{}",
      "process.env.NEXT_PUBLIC_SUPABASE_URL": JSON.stringify("https://example.invalid"),
      "process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("local-test"),
    },
    build: { write: false, lib: { entry: resolve("e2e/fixtures/qonto-sync.tsx"), name: "BankSyncCheck", formats: ["iife"] } },
  });
  const output = Array.isArray(out) ? out[0] : out;
  if (!output || !("output" in output)) throw new Error("Montage de la synchronisation impossible.");
  bundle = output.output[0].code;
});

async function prepare(page: Page, allowed = true) {
  page.on("pageerror", error => { throw error; });
  const counts = { bootstrap: 0, balances: 0, journal: 0 };
  await page.route("**/__bank-sync", route => route.fulfill({ contentType: "text/html; charset=utf-8",
    body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script src="/__bank-sync.js"></script>' }));
  await page.route("**/__bank-sync.js", route => route.fulfill({ contentType: "text/javascript; charset=utf-8", body: bundle }));
  await page.route("**/api/bootstrap", route => {
    counts.bootstrap++;
    return route.fulfill({ json: { workspace: { userId: "user", organizationId: company, canManageBusiness: allowed }, data: {} } });
  });
  await page.route("**/api/integrations/qonto/balance", route => {
    counts.balances++;
    return route.fulfill({ json: { state: "ready", fetchedAt: new Date().toISOString(),
      balance: { balanceCents: 10000 * counts.balances, accountCount: 1, availableCents: null } } });
  });
  await page.route("**/api/integrations/qonto?filter=*", route => {
    counts.journal++;
    return route.fulfill({ json: { configured: true, cronConfigured: true, transactions: [], total: counts.journal,
      connection: { enabled: true, connected: true, organization_name: "Compte de test", accounts: [] } } });
  });
  return counts;
}

test("ouverture, navigation pendant l’import, puis synchronisation manuelle du journal et du dashboard", async ({ page }) => {
  const counts = await prepare(page);
  const imports: unknown[] = [];
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/integrations/qonto", async route => {
    imports.push(route.request().postDataJSON());
    if (imports.length === 1) await held;
    await route.fulfill({ json: { busy: false, pending: false } });
  });
  await page.goto("/__bank-sync");
  const balance = page.getByRole("button", { name: "Actualiser la trésorerie Qonto" });
  const change = page.getByRole("button", { name: "Changer de page" });
  await expect.poll(() => imports.length).toBe(1);
  await expect(balance).toBeDisabled();
  await change.click();
  await expect(page.getByRole("button", { name: "Synchronisation…" })).toBeDisabled();
  await expect(page.getByText("1 mouvement(s)")).toBeVisible();
  release();
  const sync = page.getByRole("button", { name: "Synchroniser maintenant" });
  await expect(sync).toBeEnabled();
  await expect(page.getByText("2 mouvement(s)")).toBeVisible();
  expect(imports).toEqual([{ action: "sync", expectedOrganizationId: company }]);
  expect(counts.bootstrap).toBe(2);
  await sync.click();
  await expect(page.getByText("3 mouvement(s)")).toBeVisible();
  await change.click();
  await expect(balance).toBeEnabled();
  await balance.click();
  await expect.poll(() => counts.bootstrap).toBe(4);
  expect(imports).toHaveLength(3);
  await expect(page.getByRole("region", { name: "Trésorerie actuelle" })).toContainText(/300\s*€/);
});

test("une erreur à l’ouverture ne bloque ni l’application ni un nouvel essai", async ({ page }) => {
  await prepare(page);
  let calls = 0;
  await page.route("**/api/integrations/qonto", route => ++calls === 1
    ? route.fulfill({ status: 503, json: { error: "Indisponible" } })
    : route.fulfill({ json: { busy: false, pending: false } }));
  await page.goto("/__bank-sync");
  await expect(page.getByText(/Synchronisation Qonto interrompue/)).toBeVisible();
  await page.getByRole("button", { name: "Actualiser la trésorerie Qonto" }).click();
  await expect(page.getByText("Synchronisation Qonto terminée.")).toBeVisible();
  expect(calls).toBe(2);
});

test("aucun accès bancaire au démarrage ou à la navigation pour un employé", async ({ page }) => {
  await prepare(page, false);
  const calls: string[] = [];
  page.on("request", req => { if (req.url().includes("/api/integrations/qonto")) calls.push(req.url()); });
  await page.goto("/__bank-sync");
  await page.getByRole("button", { name: "Changer de page" }).click();
  await expect(page.getByText("Journal réservé à la gestion")).toBeVisible();
  expect(calls).toEqual([]);
});

test("attend le premier affichage et ne réimporte pas à chaque changement d’onglet", async ({ page }) => {
  await prepare(page);
  let calls = 0;
  await page.route("**/api/integrations/qonto", route => {
    calls++;
    return route.fulfill({ json: { busy: false, pending: false } });
  });
  await page.clock.setFixedTime(new Date("2026-12-15T10:00:00Z"));
  await page.addInitScript(() => Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" }));
  const visibility = (value: string) => page.evaluate(state => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
    document.dispatchEvent(new Event("visibilitychange"));
  }, value);
  await page.goto("/__bank-sync");
  await page.getByRole("button", { name: "Changer de page" }).click();
  const sync = page.getByRole("button", { name: "Synchroniser maintenant" });
  await expect(sync).toBeEnabled();
  expect(calls).toBe(0);
  await visibility("visible");
  await expect.poll(() => calls).toBe(1);
  await expect(sync).toBeEnabled();
  await visibility("hidden");
  await visibility("visible");
  await visibility("hidden");
  await page.clock.setFixedTime(new Date("2026-12-15T10:01:01Z"));
  await visibility("visible");
  await expect.poll(() => calls).toBe(2);
  await expect(sync).toBeEnabled();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => calls).toBe(3);
});
