import { defineConfig } from "@playwright/test";
import { fileURLToPath } from "node:url";

const resultsDir = new URL("./test-results/", import.meta.url);

export default defineConfig({
  testDir: "./tests",
  timeout: 60_000,
  workers: 1,
  outputDir: fileURLToPath(new URL("runs/", resultsDir)),
  reporter: [
    ["list"],
    [
      "json",
      { outputFile: fileURLToPath(new URL("results.json", resultsDir)) },
    ],
  ],
  webServer: process.env.PLAYWRIGHT_BASE_URL
    ? undefined
    : {
        command: "npm run dev -- --port 5174 --strictPort",
        url: "http://localhost:5174",
        reuseExistingServer: true,
        timeout: 60_000,
      },
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL || "http://localhost:5174",
    browserName: "chromium",
    channel: "msedge",
    // Keep real desktop scrollbars so scroll-lock compensation regressions are visible.
    launchOptions: {
      ignoreDefaultArgs: ["--hide-scrollbars"],
      args: ["--disable-features=OverlayScrollbar,OverlayScrollbars"],
    },
    viewport: { width: 1440, height: 1000 },
    trace: "retain-on-failure",
  },
});
