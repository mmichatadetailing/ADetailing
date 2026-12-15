import { expect, test } from "@playwright/test";

test("le menu du planning conserve le choix sur ordinateur et reste un tiroir sur mobile", async ({ page, isMobile }) => {
  await page.goto("/planning");
  const menu = page.getByRole("navigation", { name: "Menu principal" });
  const collapse = page.getByRole("button", { name: "Replier le menu latéral" });
  const expand = page.getByRole("button", { name: "Déplier le menu latéral" });
  const mobile = page.getByRole("button", { name: "Ouvrir le menu" });

  if (isMobile) {
    await expect(collapse).toBeHidden();
    await expect(menu).toBeHidden();
    await mobile.click();
    await expect(mobile).toHaveAttribute("aria-expanded", "true");
    await menu.getByRole("link", { name: "Clients", exact: true }).click();
    await expect(page).toHaveURL(/\/clients$/);
    await expect(menu).toBeHidden();
    await mobile.click();
    await page.keyboard.press("Escape");
    await expect(mobile).toBeFocused();
    return;
  }

  await expect(mobile).toBeHidden();
  await expect(menu.getByRole("link", { name: "Planning", exact: true })).toHaveAttribute("aria-current", "page");
  const header = page.getByRole("banner");
  const originalLeft = await header.evaluate((element) => element.getBoundingClientRect().left);
  expect(originalLeft).toBeGreaterThan(0);
  await collapse.focus();
  await page.keyboard.press("Enter");
  await expect(expand).toBeFocused();
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await expect(menu).toBeHidden();
  await expect.poll(() => header.evaluate((element) => element.getBoundingClientRect().left)).toBe(0);

  await header.getByRole("link", { name: "Boîte de réception" }).click();
  await expect(page).toHaveURL(/\/inbox$/);
  await page.reload();
  await expect(expand).toBeVisible();
  await expect(menu).toBeHidden();
  await expand.click();
  await expect(collapse).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => header.evaluate((element) => element.getBoundingClientRect().left)).toBe(originalLeft);
  await page.reload();
  await expect(menu.getByRole("link", { name: "Boîte de réception" })).toHaveAttribute("aria-current", "page");
});

test("le tiroir ne modifie pas le choix du bureau, même si le stockage est bloqué", async ({ page }) => {
  await page.addInitScript(() => {
    const save = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "adetailing-sidebar-collapsed") throw new DOMException("Stockage indisponible", "QuotaExceededError");
      return save.call(this, key, value);
    };
  });
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/planning");
  await page.getByRole("button", { name: "Replier le menu latéral" }).click();
  const expand = page.getByRole("button", { name: "Déplier le menu latéral" });
  await expect(expand).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(expand).toBeHidden();
  await page.getByRole("button", { name: "Ouvrir le menu" }).click();
  await expect(page.getByRole("dialog", { name: "Navigation" })).toBeVisible();
  await expect(page.locator("body")).toHaveCSS("overflow", "hidden");
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(page.getByRole("dialog", { name: "Navigation", includeHidden: true })).toHaveCount(0);
  await expect(page.locator("body")).not.toHaveCSS("overflow", "hidden");
  await expect(expand).toBeFocused();
  await expand.click();
  await expect(page.getByRole("navigation", { name: "Menu principal" })).toBeVisible();
});
