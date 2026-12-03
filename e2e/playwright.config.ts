import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

// Usa el Chromium ya descargado si existe (Bazzite); si no, el de Playwright
// (`pnpm --dir e2e exec playwright install chromium`).
const localChromium = join(homedir(), ".cache/ms-playwright/chromium-1140/chrome-linux/chrome");
const executablePath = process.env.PW_CHROMIUM ?? (existsSync(localChromium) ? localChromium : undefined);

const root = resolve(import.meta.dirname, "..");
const dataDir = join(root, ".e2e-data");

export default defineConfig({
  testDir: "./tests",
  globalTeardown: "./global-teardown.ts",
  // Las pruebas comparten una BD y siguen una historia (setup → uso), por eso van en serie.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 8_000 },
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    baseURL: "http://localhost:1420",
    viewport: { width: 1366, height: 768 },
    locale: "es-MX",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    launchOptions: executablePath ? { executablePath } : {},
  },
  webServer: [
    {
      // API real con una BD nueva en cada corrida; también abre la red local en 7780
      // (sirve dist/, que test-all.sh o el job E2E de CI compilan antes).
      // scripts/gg.sh usa el distrobox gg-dev en desarrollo y ejecuta directo en CI
      // (sin distrobox o con GG_NO_DISTROBOX=1).
      // E2E_API_CMD permite otro arranque (p. ej. scripts/e2e-wine.sh: el .exe de Windows en Wine);
      // recibe la carpeta de datos como primer argumento.
      command: `(pkill -f "[e]xamples.api_server"; sleep 1; true) && rm -rf "${dataDir}" && ${
        process.env.E2E_API_CMD
          ? `${process.env.E2E_API_CMD} "${dataDir}"`
          : `"${root}/scripts/gg.sh" env GG_LAN_ENABLE=1 GG_LAN_PORT=7780 cargo run --quiet --manifest-path src-tauri/Cargo.toml --example api_server -- "${dataDir}"`
      }`,
      url: "http://127.0.0.1:7777/api/health",
      timeout: 600_000,
      reuseExistingServer: false,
      stdout: "ignore",
    },
    {
      command: `pnpm --dir "${root}" exec vite --port 1420 --strictPort`,
      url: "http://localhost:1420",
      timeout: 60_000,
      reuseExistingServer: false,
    },
  ],
});
