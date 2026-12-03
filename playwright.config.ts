import { defineConfig, devices } from "@playwright/test";

const production = process.env.PLAYWRIGHT_PRODUCTION === "1";
const port = Number(process.env.PLAYWRIGHT_PORT || 3000);
const url = `http://127.0.0.1:${port}`;
const channel = process.platform === "win32" ? { channel: "msedge" } : {};

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  // Keep browser checks responsive while Next.js compiles on the same machine.
  workers: 2,
  retries: 0,
  reporter: "list",
  use: { baseURL: url, trace: "retain-on-failure", screenshot: "only-on-failure", timezoneId: "Europe/Paris" },
  webServer: {
    command: `node node_modules/next/dist/bin/next ${production ? "start" : "dev"} --hostname 127.0.0.1 --port ${port}`,
    url: url + "/dashboard",
    reuseExistingServer: false,
    timeout: 120_000,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: "", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "" },
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], ...channel } },
    { name: "mobile", use: { ...devices["Pixel 7"], browserName: "chromium", ...channel } },
  ],
});

