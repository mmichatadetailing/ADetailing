import { expect, test } from "@playwright/test";

test("terrain : trajet, chrono, reprise, validation et photos dans le dossier", async ({ page, isMobile }, testInfo) => {
  await page.clock.setFixedTime(new Date("2026-07-31T06:30:00Z"));
  await page.goto("/dashboard");
  await page.getByRole("link", { name: isMobile ? "Terrain" : "Mode terrain", exact: true }).click();
  const visit = page.getByRole("article", { name: "Intervention sélectionnée" });
  await expect(visit.getByRole("link", { name: "Itinéraire" })).toHaveAttribute("href", /maps\/dir\/.*destination=32%20chemin/);
  await expect(visit.getByRole("link", { name: "Appeler" })).toHaveAttribute("href", /^tel:/);
  await page.screenshot({ path: testInfo.outputPath("terrain.png"), fullPage: true });
  await visit.getByRole("button", { name: "Démarrer l’intervention" }).click();
  await expect(page.getByRole("timer")).toHaveText("00:00:00");
  await page.clock.setFixedTime(new Date("2026-07-31T07:00:00Z"));
  await visit.getByRole("button", { name: "Mettre en pause" }).click();
  await page.clock.setFixedTime(new Date("2026-07-31T08:00:00Z"));
  await page.reload();
  await expect(page.getByRole("timer")).toHaveText("00:30:00");
  await visit.getByRole("button", { name: "Reprendre" }).click();
  await page.clock.setFixedTime(new Date("2026-07-31T08:40:00Z"));
  await expect(page.getByRole("timer")).toHaveText("01:10:00");
  await visit.getByRole("button", { name: "Valider la tâche suivante" }).click();
  await expect(visit.getByText("1 / 16", { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("terrain-chrono.png"), fullPage: true });
  await visit.getByRole("button", { name: "Avant", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Galerie").setInputFiles({ name: "test.png", mimeType: "image/png", buffer: await page.screenshot() });
  await dialog.getByRole("button", { name: "Enregistrer la photo" }).click();
  await expect(visit.getByRole("button", { name: "Avant · Photo 1" })).toBeVisible();
  await visit.getByRole("button", { name: "Terminer" }).click();
  await expect(dialog.getByLabel(/Durée réelle/)).toHaveValue("70");
  await expect(dialog.getByRole("button", { name: "Confirmer la fin" })).toBeDisabled();
  await dialog.getByLabel(/Melvyn/).fill("50");
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "Confirmer la fin" }).click();
  await expect(visit.getByText("Terminée", { exact: true })).toBeVisible();
  await expect(visit.getByRole("button", { name: "Espèces" })).toBeVisible();
  await visit.getByRole("link", { name: "Fiche complète" }).click();
  await dialog.getByRole("button", { name: "Avant · Photo 1" }).click();
  await expect(page.getByRole("img", { name: "Photo Avant" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("terrain : visite incluse, solde partiel et changement de journée sur petit écran", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.clock.setFixedTime(new Date("2026-07-31T12:00:00Z"));
  await page.addInitScript(() => {
    const key = "adetailing-pilotage-demo-v1";
    if (localStorage.getItem(key)) return;
    const job = {
      id: "cash", title: "Lavage", clientId: "c", status: "completed", startAt: "2026-07-31T07:00:00Z",
      plannedDurationMinutes: 45, workers: [{ memberId: "member", plannedMinutes: 45 }], address: "",
      items: [{ id: "i", label: "Lavage", quantity: 1, revenueAllocated: 9000 }],
      productCost: 0, travelCost: 0, otherDirectCosts: 0, checklistDone: 0, checklistTotal: 0,
    };
    localStorage.setItem(key, JSON.stringify({ version: 1, state: {
      interventions: [job, { ...job, id: "visit", title: "Forfait", maintenanceContractId: "contract", startAt: "2026-07-31T10:00:00Z" }],
      clients: [{ id: "c", firstName: "Jean", lastName: "Test", phone: "" }], team: [{ id: "member", firstName: "Alban" }],
      payments: [{ interventionId: "cash", bankLinked: true, id: "qonto", paidAt: job.startAt, amount: 4000, method: "Virement" }],
    } }));
  });
  await page.goto("/terrain");
  const visit = page.getByRole("article");
  await expect(visit.getByText(/0 € à encaisser/)).toBeVisible();
  await expect(visit.getByText("Espèces")).toHaveCount(0);
  await expect(visit.getByRole("link", { name: "Appeler" })).toHaveCount(0);
  await page.getByRole("button", { name: /Lavage/ }).click();
  await expect(visit).toContainText(/50\s*€/);
  await visit.getByRole("button", { name: "Espèces" }).click();
  await page.getByRole("button", { name: "Confirmer les espèces reçues" }).click();
  await expect(visit).toContainText("Encaissée");
  await expect(visit.getByText("Espèces")).toHaveCount(0);
  await page.getByRole("button", { name: "Jour suivant" }).click();
  await expect(page.getByText("Aucune intervention ce jour")).toBeVisible();
  await page.getByRole("button", { name: "Revenir à aujourd’hui" }).click();
  await expect(visit).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
