import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const isProduction = process.env.VERCEL_ENV === "production";

function run(label, command, args, cwd = repoRoot) {
  console.log(`[VERCEL BUILD] ${label}`);
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    env: process.env,
    shell: process.platform === "win32",
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

if (isProduction && process.env.DATABASE_URL) {
  run("Applying idempotent database migrations", process.execPath, ["scripts/migrate.mjs"]);
} else if (isProduction) {
  console.warn("[VERCEL BUILD] DATABASE_URL is not set during the build; skipping migrations.");
} else {
  console.log(`[VERCEL BUILD] VERCEL_ENV=${process.env.VERCEL_ENV || "unset"}; skipping migrations.`);
}

run("Building apps/web", "npm", ["run", "build:next"], resolve(repoRoot, "apps/web"));
