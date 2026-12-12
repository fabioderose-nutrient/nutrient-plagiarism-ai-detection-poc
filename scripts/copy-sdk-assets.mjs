// Copies the Web SDK runtime next to the app so it is served from the same origin.
import { cpSync, existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const from = path.join(root, "node_modules", "@nutrient-sdk", "viewer", "dist", "nutrient-viewer-lib");
const to = path.join(root, "client", "public", "nutrient-viewer-lib");

if (existsSync(from)) {
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true });
  console.log("Web SDK assets copied to client/public/nutrient-viewer-lib");
}
