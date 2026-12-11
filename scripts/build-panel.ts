/**
 * Mete el JS y el CSS del panel (src/panel/client) en src/panel/assets.ts, para
 * que viajen dentro del núcleo que se publica: el servidor no tiene que servir
 * archivos aparte.
 *
 *   npm run panel:build
 *
 * test/panel.test.ts falla si assets.ts no está al día con src/panel/client.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

export function panelAssetsSource(): string {
  const js = readFileSync(`${ROOT}src/panel/client/app.js`, "utf8").replace(/\r\n/g, "\n");
  const css = readFileSync(`${ROOT}src/panel/client/app.css`, "utf8").replace(/\r\n/g, "\n");
  const version = createHash("sha256").update(js).update(css).digest("hex").slice(0, 10);
  return [
    "// Generado por scripts/build-panel.ts desde src/panel/client. No se edita a mano: npm run panel:build",
    `export const PANEL_VERSION = ${JSON.stringify(version)};`,
    `export const PANEL_JS = ${JSON.stringify(js)};`,
    `export const PANEL_CSS = ${JSON.stringify(css)};`,
    "",
  ].join("\n");
}

const self = fileURLToPath(import.meta.url).toLowerCase();
if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === self) {
  writeFileSync(`${ROOT}src/panel/assets.ts`, panelAssetsSource());
  console.log("src/panel/assets.ts al día");
}
