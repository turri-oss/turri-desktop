// Development: Vite serves the window with hot reload, and Electron is started on it once the main process is built.
// turri is the clone of its core beside this one (../turri-core), its sources as they are, when there is one - TURRI_DEV
// names another, and TURRI_DEV=npm (npm run dev:npm) the package from npm.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createServer } from "vite";
import electron from "electron";
import { buildElectron, buildNotices } from "./build.mjs";

const server = await createServer();
await server.listen();
await buildElectron();
buildNotices();
const url = server.resolvedUrls.local[0];
const env = { ...process.env, VITE_DEV_SERVER_URL: url };
if (env.TURRI_DEV === "npm") delete env.TURRI_DEV;
else if (env.TURRI_DEV === undefined && existsSync(resolve("../turri-core/src/api/session.ts"))) env.TURRI_DEV = resolve("../turri-core");
console.log(env.TURRI_DEV ? `turri's core from the clone at ${env.TURRI_DEV}` : "turri's core from npm (@turri-dev/core)");
const app = spawn(electron, ["."], { stdio: "inherit", env });
app.on("exit", async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
