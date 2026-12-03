import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const baseEnvironment = {
  HOME: process.env.HOME ?? "/Users/monmac",
  PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
  TMPDIR: process.env.TMPDIR ?? "/tmp",
};
const loginPassword = randomBytes(32).toString("base64url");
const runtimeToken = randomBytes(32).toString("hex");
const children = [];

function launch(label, args, extraEnvironment = {}) {
  const child = spawn("pnpm", args, {
    cwd: root,
    env: { ...baseEnvironment, ...extraEnvironment },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (value) => process.stdout.write(`[${label}] ${value}`));
  child.stderr.on("data", (value) => process.stderr.write(`[${label}] ${value}`));
  child.once("error", (error) => process.stderr.write(`[${label}] ${error.message}\n`));
  children.push(child);
  return child;
}

async function waitFor(url, label) {
  const deadline = Date.now() + 30_000;
  let lastError = "aucune réponse";
  while (Date.now() < deadline) {
    if (children.some((child) => child.exitCode !== null)) {
      throw new Error(`${label}: un serveur s'est arrêté avant d'être prêt.`);
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await delay(250);
  }
  throw new Error(`${label}: délai de démarrage dépassé (${lastError}).`);
}

async function stop() {
  for (const child of children) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
  }
  await Promise.all(children.map((child) => new Promise((resolvePromise) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolvePromise();
    child.once("exit", resolvePromise);
    setTimeout(() => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
      resolvePromise();
    }, 3_000).unref();
  })));
}

let stopping = false;
async function handleStop() {
  if (stopping) return;
  stopping = true;
  await stop();
  process.exit(0);
}
process.on("SIGINT", () => void handleStop());
process.on("SIGTERM", () => void handleStop());

try {
  launch("runtime-mock", ["exec", "node", "orchestration/evidence/c6-runtime-mock.mjs"], {
    C6_PROOF_RUNTIME_TOKEN: runtimeToken,
  });
  launch("gateway", ["exec", "node", "server/factoryState.ts"], {
    FACTORY_HOST: "127.0.0.1",
    FACTORY_PORT: "8787",
    FACTORY_CORS_ORIGIN: "http://localhost:4176",
    FACTORY_MISSIONS_READ_ENABLED: "true",
    FACTORY_MISSIONS_READ_BASE_URL: "http://127.0.0.1:8791",
    FACTORY_MISSIONS_READ_TOKEN: runtimeToken,
    FACTORY_MISSIONS_LOGIN_PASSWORD: loginPassword,
    FACTORY_MISSIONS_ALLOWED_ORIGINS: "http://localhost:4176",
  });
  launch("vite", ["run", "dev", "--host", "127.0.0.1"], {
    VITE_FACTORY_API_BASE: "http://localhost:8787",
    VITE_FACTORY_POLL_MS: "1000",
  });

  await waitFor("http://127.0.0.1:8791/healthz", "runtime mock");
  await waitFor("http://127.0.0.1:8787/healthz", "gateway");
  await waitFor("http://127.0.0.1:4176/", "Vite");
  process.stdout.write(`READY frontend=http://localhost:4176 gateway=http://localhost:8787 runtime-mock=http://127.0.0.1:8791\nTEST_LOGIN_PASSWORD=${loginPassword}\n`);
  process.stdout.write("Open the frontend in a browser, log in with the synthetic password, verify the mission, then press Ctrl+C here.\n");
  await new Promise(() => {});
} catch (error) {
  process.stderr.write(`C6 browser proof startup failed: ${error instanceof Error ? error.message : String(error)}\n`);
  await stop();
  process.exitCode = 1;
}
