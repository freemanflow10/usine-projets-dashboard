import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const ports = [4176, 8787, 8791];
const chromePath = process.env.C6_CHROME_PATH
  ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const password = randomBytes(32).toString("base64url");
const runtimeToken = randomBytes(32).toString("hex");
const children = [];
let viteServer;
let browserSocket;
let profileRoot;
let viteEnvironmentRoot;
let screenshotRoot;
let viteEnvironmentBefore = new Map();
let stopSignal;
let failure;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function listenStatus(port) {
  return new Promise((resolveStatus) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.setTimeout(500);
    socket.once("connect", () => {
      socket.destroy();
      resolveStatus("open");
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolveStatus("open");
    });
    socket.once("error", (error) => {
      socket.destroy();
      resolveStatus(error.code === "ECONNREFUSED" ? "closed" : error.code ?? "error");
    });
  });
}

async function assertPortsClosed(stage) {
  const states = await Promise.all(ports.map(async (port) => [port, await listenStatus(port)]));
  const open = states.filter(([, state]) => state !== "closed");
  if (open.length > 0) {
    throw new Error(`${stage}: ports non fermés: ${open.map(([port, state]) => `${port}=${state}`).join(", ")}`);
  }
  process.stdout.write(`PASS ports ${ports.join(", ")} fermés ${stage}\n`);
}

function launch(label, args, extraEnvironment = {}) {
  const child = spawn("pnpm", args, {
    cwd: root,
    env: {
      HOME: process.env.HOME ?? "/Users/monmac",
      PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
      TMPDIR: process.env.TMPDIR ?? "/tmp",
      ...extraEnvironment,
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.c6Label = label;
  child.stdout.setEncoding("utf8");
  if (label === "runtime-mock") {
    child.stdout.on("data", (value) => process.stdout.write(`[${label}] ${value}`));
  } else {
    child.stdout.resume();
  }
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (value) => process.stderr.write(`[${label}] ${value}`));
  child.once("error", (error) => {
    failure ??= new Error(`${label}: ${error.message}`);
  });
  children.push(child);
  return child;
}

async function waitFor(url, label) {
  const deadline = Date.now() + 30_000;
  let lastError = "aucune réponse";
  while (Date.now() < deadline) {
    if (failure) throw failure;
    if (children.some((child) => child.exitCode !== null)) {
      throw new Error(`${label}: un service s'est arrêté avant d'être prêt.`);
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await delay(200);
  }
  throw new Error(`${label}: délai de démarrage dépassé (${lastError}).`);
}

async function stopChild(child) {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
  const waitForExit = (timeoutMs) => new Promise((resolveExit) => {
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      resolveExit(false);
    }, timeoutMs);
    const onExit = () => {
      clearTimeout(timer);
      resolveExit(true);
    };
    child.once("exit", onExit);
    if (child.exitCode !== null || child.signalCode !== null) onExit();
  });
  if (await waitForExit(3_000)) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch (error) {
    if (error.code !== "ESRCH") child.kill("SIGKILL");
  }
  assert(await waitForExit(2_000), `${child.c6Label} launcher process did not exit after SIGKILL.`);
}

function createCdpClient(socket, sessionId) {
  let nextId = 0;
  const pending = new Map();
  const listeners = new Set();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id !== undefined) {
      if (message.sessionId !== sessionId) return;
      const resolver = pending.get(message.id);
      if (!resolver) return;
      pending.delete(message.id);
      if (message.error) resolver.reject(new Error(message.error.message));
      else resolver.resolve(message.result);
      return;
    }
    if (message.sessionId !== sessionId) return;
    for (const listener of listeners) listener(message);
  });

  return {
    send(method, params = {}) {
      const id = ++nextId;
      return new Promise((resolveResponse, rejectResponse) => {
        pending.set(id, { resolve: resolveResponse, reject: rejectResponse });
        socket.send(JSON.stringify({ id, method, params, sessionId }));
      });
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

async function openBrowserTarget() {
  const executable = await import("node:fs/promises").then(({ access }) => access(chromePath).then(() => true, () => false));
  assert(executable, `Chrome introuvable: ${chromePath}; indique C6_CHROME_PATH vers un binaire Chrome local.`);
  const child = spawn(chromePath, [
    "--headless=new",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disable-default-apps",
    "--disable-extensions",
    "--disable-features=MediaRouter,OptimizationHints,AutofillServerCommunication",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
    "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileRoot}`,
    "about:blank",
  ], { detached: true, stdio: ["ignore", "ignore", "pipe"] });
  child.stderr.setEncoding("utf8");
  let debugUrl = "";
  let stderrTail = "";
  child.stderr.on("data", (chunk) => {
    stderrTail = `${stderrTail}${chunk}`.slice(-2_000);
    const match = stderrTail.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[^\s]+)/);
    if (match) debugUrl = match[1];
  });
  children.push(child);

  const deadline = Date.now() + 15_000;
  while (!debugUrl && Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Chrome a quitté (${child.exitCode}).`);
    await delay(100);
  }
  assert(debugUrl, `Chrome n'a pas ouvert le canal DevTools: ${stderrTail}`);

  const socket = new WebSocket(debugUrl);
  await new Promise((resolveOpen, rejectOpen) => {
    socket.addEventListener("open", resolveOpen, { once: true });
    socket.addEventListener("error", () => rejectOpen(new Error("Connexion CDP à Chrome refusée.")), { once: true });
  });
  browserSocket = socket;
  const browser = createCdpClient(socket);
  const { targetId } = await browser.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await browser.send("Target.attachToTarget", { targetId, flatten: true });
  return { page: createCdpClient(socket, sessionId), browser, targetId };
}

async function evaluate(page, expression) {
  const result = await page.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text ?? "Erreur JavaScript dans la page.");
  return result.result?.value;
}

async function waitForPageText(page, text, expectPresent = true, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  let body = "";
  while (Date.now() < deadline) {
    body = await evaluate(page, "document.body.innerText");
    const present = body.includes(text);
    if (present === expectPresent) return body;
    await delay(150);
  }
  throw new Error(`Texte navigateur ${expectPresent ? "absent" : "toujours présent"}: ${text}; extrait=${body.slice(0, 400)}`);
}

async function setSyntheticRuntimeState(state) {
  const response = await fetch("http://127.0.0.1:8791/__test/control", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(state),
  });
  assert(response.ok, `Commande de fixture runtime refusée: HTTP ${response.status}`);
}

function waitForCdpEvent(page, method, timeoutMs = 12_000) {
  return new Promise((resolveEvent, rejectEvent) => {
    const timeout = setTimeout(() => {
      unsubscribe();
      rejectEvent(new Error(`Événement CDP non reçu: ${method}.`));
    }, timeoutMs);
    const unsubscribe = page.onEvent((message) => {
      if (message.method !== method) return;
      clearTimeout(timeout);
      unsubscribe();
      resolveEvent(message.params);
    });
  });
}

async function runBrowserAssertions() {
  const { page, browser, targetId } = await openBrowserTarget();
  const requestsById = new Map();
  const missionResponses = [];
  const detailResponses = [];
  const completedRequests = new Set();
  const cookieHeaders = new Map();
  const pageUrls = new Set();
  let defaultExecutionContextId;
  let executionContextEpoch = 0;
  page.onEvent((message) => {
    if (message.method === "Runtime.executionContextsCleared") {
      defaultExecutionContextId = undefined;
      executionContextEpoch += 1;
    }
    if (message.method === "Runtime.executionContextCreated" && message.params.context.auxData?.isDefault) {
      defaultExecutionContextId = message.params.context.id;
      executionContextEpoch += 1;
    }
    if (message.method === "Network.requestWillBeSent") {
      const { requestId, request } = message.params;
      requestsById.set(requestId, { url: request.url, timestamp: message.params.timestamp });
      pageUrls.add(request.url);
    }
    if (message.method === "Network.responseReceived") {
      const { response } = message.params;
      if (response.url.includes("/api/missions/v2?limit=8")) {
        missionResponses.push({
          requestId: message.params.requestId,
          status: response.status,
          timestamp: message.params.timestamp,
        });
      }
      if (response.url.includes("/api/missions/v2/123e4567-e89b-12d3-a456-426614174000")) {
        detailResponses.push({ requestId: message.params.requestId, status: response.status });
      }
      pageUrls.add(response.url);
    }
    if (message.method === "Network.loadingFinished") completedRequests.add(message.params.requestId);
    if (message.method === "Network.requestWillBeSentExtraInfo") {
      const cookie = message.params.headers?.Cookie ?? message.params.headers?.cookie ?? "";
      if (cookie) cookieHeaders.set(message.params.requestId, cookie);
    }
  });
  await page.send("Page.enable");
  await page.send("Runtime.enable");
  await page.send("Network.enable");
  const initialLoadPromise = waitForCdpEvent(page, "Page.loadEventFired");
  const initialNavigation = await page.send("Page.navigate", { url: "http://localhost:4176/" });
  assert(!initialNavigation.errorText, `Navigation initiale échouée: ${initialNavigation.errorText}`);
  await initialLoadPromise;
  await waitForCondition(() => defaultExecutionContextId !== undefined, "Contexte JavaScript initial stable");

  const lockedBody = await waitForPageText(page, "Secret de lecture du cockpit");
  assert(!lockedBody.includes("Synthetic browser proof mission"), "La mission est visible avant authentification.");
  process.stdout.write("PASS écran initial non authentifié, sans mission\n");

  const inputReady = await evaluate(page, `(() => {
    const field = [...document.querySelectorAll('input')].find((item) => item.type === 'password');
    if (!field) return false;
    field.focus();
    return true;
  })()`);
  assert(inputReady, "Champ du mot de passe introuvable.");
  await page.send("Input.insertText", { text: password });
  const clicked = await evaluate(page, `(() => {
    const button = [...document.querySelectorAll('button')].find((item) => item.innerText.trim() === 'Ouvrir la lecture');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  assert(clicked, "Bouton d'ouverture de la lecture introuvable.");

  const liveBody = await waitForPageText(page, "Synthetic browser proof mission");
  assert(liveBody.includes("Lecture en direct"), "L'écran n'indique pas une lecture authentifiée.");
  assert(liveBody.includes("c6-proof"), "La mission mock affichée n'a pas le projet attendu.");
  assert(liveBody.includes("Terminée") && liveBody.includes("Tentative 2"),
    "La mission synthétique terminée et sa seconde tentative ne sont pas visibles.");
  process.stdout.write("PASS login synthétique et mission mock visible\n");

  const cookieResult = await page.send("Network.getAllCookies");
  const cookie = cookieResult.cookies?.find((item) => item.name === "__Host-FactoryMissionSession");
  assert(cookie, "Cookie de session __Host-FactoryMissionSession absent de Chrome.");
  assert(cookie.secure === true && cookie.httpOnly === true && cookie.sameSite === "Strict" && cookie.path === "/",
    `Attributs cookie inattendus: secure=${cookie.secure}, httpOnly=${cookie.httpOnly}, sameSite=${cookie.sameSite}, path=${cookie.path}`);
  assert(cookie.domain === "localhost", `Cookie pas host-only localhost: domain=${cookie.domain}`);

  const previousRequestIds = new Set(requestsById.keys());
  const previousContextEpoch = executionContextEpoch;
  const reloadLoadPromise = waitForCdpEvent(page, "Page.loadEventFired");
  await page.send("Page.reload", { ignoreCache: true });
  const reloadLoad = await reloadLoadPromise;
  await waitForCondition(() => (
    defaultExecutionContextId !== undefined && executionContextEpoch > previousContextEpoch
  ), "Nouveau contexte JavaScript après reload");
  const reloadedBody = await waitForPageText(page, "Synthetic browser proof mission");
  assert(reloadedBody.includes("Lecture en direct"), "Après reload, la lecture n'est pas authentifiée.");
  let missionResponse;
  await waitForCondition(() => {
    missionResponse = missionResponses.find(({ requestId, status, timestamp }) => (
      status === 200
      && !previousRequestIds.has(requestId)
      && timestamp > reloadLoad.timestamp
      && requestsById.get(requestId)?.timestamp > reloadLoad.timestamp
      && cookieHeaders.has(requestId)
    ));
    return missionResponse !== undefined;
  }, "GET missions post-reload avec cookie et réponse 200");
  await waitForCondition(() => completedRequests.has(missionResponse.requestId), "Corps complet de la réponse gateway");
  const response = await page.send("Network.getResponseBody", { requestId: missionResponse.requestId });
  const responseText = response.base64Encoded ? Buffer.from(response.body, "base64").toString("utf8") : response.body;
  const responseJson = JSON.parse(responseText);
  assert(responseJson.cockpitContractVersion === 2
    && responseJson.missions?.some((task) => task.missionId === "123e4567-e89b-12d3-a456-426614174000"
      && task.title === "Synthetic browser proof mission" && task.projectId === "c6-proof"
      && task.status === "succeeded" && task.attemptCount === 2 && task.proofAvailable === true),
  "La réponse backend v2 n'a pas fourni le résumé synthétique attendu.");
  const reloadedGeneratedAt = await evaluate(page, "document.querySelector('[data-testid=\"catalog-generated-at\"]')?.dateTime");
  assert(responseJson.generatedAt === reloadedGeneratedAt && Number.isFinite(Date.parse(reloadedGeneratedAt)),
    "La date visible ne correspond pas au generatedAt de la réponse catalogue.");
  const cookieHeader = cookieHeaders.get(missionResponse.requestId);
  assert(cookieHeader?.includes("__Host-FactoryMissionSession="),
    "Le navigateur n'a pas joint le cookie de session à la requête du gateway après reload.");
  process.stdout.write("PASS cookie __Host- Secure/HttpOnly/SameSite=Strict; cookie renvoyé après reload; réponse gateway v2 200 avec mission synthétique\n");

  const detailButton = await evaluate(page, `(() => {
    const button = [...document.querySelectorAll('button')].find((item) => item.innerText.trim() === 'Événements de reprise et preuve');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  assert(detailButton, "Bouton événements de reprise et preuve introuvable.");
  const detailText = await waitForPageText(page, "task.interrupted");
  assert(detailText.includes("task.requeued"), "L'événement task.requeued est absent du cockpit.");
  await waitForPageText(page, "Reprise confirmée par les événements runtime");
  await waitForCondition(() => detailResponses.some(({ status }) => status === 200), "Réponse 200 du détail v2");
  const detailResponse = detailResponses.find(({ status }) => status === 200);
  await waitForCondition(() => completedRequests.has(detailResponse.requestId), "Corps complet du détail v2");
  const detailBody = await page.send("Network.getResponseBody", { requestId: detailResponse.requestId });
  const detailJson = JSON.parse(detailBody.base64Encoded
    ? Buffer.from(detailBody.body, "base64").toString("utf8")
    : detailBody.body);
  assert(detailJson.cockpitContractVersion === 2, "Réponse détail sans contrat v2.");
  assert(detailJson.recoveryEvidence.status === "confirmed", "La réponse ne confirme pas la reprise.");
  assert(JSON.stringify(detailJson.events.filter(({ kind }) => ["task.interrupted", "task.requeued"].includes(kind)).map(({ kind }) => kind))
    === JSON.stringify(["task.interrupted", "task.requeued"]), "Ordre des événements de reprise inattendu.");
  assert(detailJson.attempts.length === 2, "Le détail ne contient pas les deux tentatives synthétiques.");
  assert(detailJson.proof.href === "https://github.com/c6-proof/synthetic/commit/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "La réponse n'a pas fourni le lien canonique du commit synthétique.");
  assert(!/prompt|result|token|sessionId|\/(?:Users|private|tmp)\//i.test(JSON.stringify(detailJson)),
    "Le détail contient un champ ou chemin interdit.");
  const proofLink = await evaluate(page, `(() => {
    const link = document.querySelector('[data-testid="mission-proof-link"]');
    return link ? { href: link.href, target: link.target, rel: link.rel, text: link.innerText } : null;
  })()`);
  assert(JSON.stringify(proofLink) === JSON.stringify({
    href: detailJson.proof.href,
    target: "_blank",
    rel: "noopener noreferrer",
    text: `Ouvrir la preuve · commit ${detailJson.proof.commitSha.slice(0, 12)}`,
  }), "Attributs ou libellé du lien preuve inattendus.");
  process.stdout.write("PASS task.interrupted → task.requeued → tentative 2; référence commit canonique et réponse expurgée\n");

  for (const viewport of [
    { width: 390, height: 844, label: "mobile" },
    { width: 768, height: 1024, label: "tablet" },
    { width: 1440, height: 1100, label: "desktop" },
  ]) {
    await page.send("Emulation.setDeviceMetricsOverride", {
      width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: viewport.width < 500,
    });
    await waitForCondition(() => page.send("Runtime.evaluate", {
      expression: "document.documentElement.clientWidth", returnByValue: true,
    }).then((result) => result.result.value === viewport.width), `${viewport.label}: viewport ${viewport.width}px`);
    const layout = await evaluate(page, `(() => {
      const link = document.querySelector('[data-testid="mission-proof-link"]');
      const rect = link?.getBoundingClientRect();
      return { viewport: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth,
        linkLeft: rect?.left ?? null, linkRight: rect?.right ?? null };
    })()`);
    assert(layout.viewport === viewport.width, `${viewport.label}: largeur viewport incorrecte.`);
    assert(layout.scrollWidth <= viewport.width,
      `${viewport.label}: débordement horizontal ${layout.scrollWidth}px > ${viewport.width}px`);
    assert(layout.linkLeft >= 0 && layout.linkRight <= viewport.width,
      `${viewport.label}: lien preuve hors du viewport (${layout.linkLeft}..${layout.linkRight}).`);
    const screenshot = await page.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    await (await import("node:fs/promises")).writeFile(join(screenshotRoot, `${viewport.label}.png`), Buffer.from(screenshot.data, "base64"));
    process.stdout.write(`PASS inspection ${viewport.label} ${viewport.width}x${viewport.height}: scrollWidth=${layout.scrollWidth}, lien preuve dans viewport\n`);
  }

  const responsesBeforeOutage = missionResponses.length;
  await setSyntheticRuntimeState({ available: false });
  const staleBody = await waitForPageText(page, "Les données de la dernière lecture sont conservées et peuvent être périmées.");
  assert(staleBody.includes("Synthetic browser proof mission"), "Les données de la dernière lecture ne sont pas conservées hors ligne.");
  const outageResponses = () => missionResponses.slice(responsesBeforeOutage);
  const outageFailures = () => outageResponses().filter(({ status }) => status === 503);
  await waitForCondition(() => outageFailures().length >= 1, "Première réponse 503 après mise hors ligne du runtime");
  const staleGeneratedAt = await evaluate(page, "document.querySelector('[data-testid=\"catalog-generated-at\"]')?.dateTime");
  // VITE_FACTORY_POLL_MS=1000 : exiger explicitement un second poll en échec,
  // sinon l'assertion passerait même si le polling s'était arrêté.
  await waitForCondition(() => outageFailures().length >= 2 && outageResponses().length >= 2,
    "Second poll du catalogue (réponse 503) pendant l'indisponibilité", 4_000);
  const stillStaleBody = await evaluate(page, "document.body.innerText");
  assert(stillStaleBody.includes("Les données de la dernière lecture sont conservées et peuvent être périmées.")
    && stillStaleBody.includes("Synthetic browser proof mission"),
  "Après le second HTTP 503, la mission n'est plus conservée ou n'est plus marquée périmée.");
  const stillStaleGeneratedAt = await evaluate(page, "document.querySelector('[data-testid=\"catalog-generated-at\"]')?.dateTime");
  assert(staleGeneratedAt === stillStaleGeneratedAt && staleGeneratedAt,
    "Après le second HTTP 503, le catalogue n'a pas conservé la date du dernier succès.");
  process.stdout.write(`PASS source indisponible: ${outageFailures().length} poll(s) en échec, mission conservée et marquée potentiellement périmée\n`);

  await setSyntheticRuntimeState({ available: true });
  const recoveredBody = await waitForPageText(page, "Lecture en direct");
  assert(recoveredBody.includes("Lecture en direct"), "Le cockpit n'est pas revenu en direct après la reprise du mock.");
  assert(!recoveredBody.includes("peuvent être périmées"), "L'indication de péremption n'a pas été retirée après une nouvelle lecture.");
  const recoveredGeneratedAt = await evaluate(page, "document.querySelector('[data-testid=\"catalog-generated-at\"]')?.dateTime");
  assert(Date.parse(recoveredGeneratedAt) > Date.parse(staleGeneratedAt), "Le timestamp du catalogue n'a pas progressé après la reprise.");
  process.stdout.write("PASS retour de la source: catalogue actualisé et données de reprise conservées\n");

  const externalRequests = [...pageUrls].filter((value) => {
    const host = new URL(value).hostname;
    return !["localhost", "127.0.0.1"].includes(host);
  });
  assert(externalRequests.length === 0, `Requête navigateur hors loopback observée: ${externalRequests.join(", ")}`);
  const { targetInfos } = await browser.send("Target.getTargets");
  const currentTarget = targetInfos.find((target) => target.targetId === targetId);
  assert(currentTarget, "Onglet Chrome de vérification disparu avant fin du test.");
  await browser.send("Target.closeTarget", { targetId });
}

async function waitForCondition(predicate, label, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(100);
  }
  throw new Error(`${label}: délai dépassé.`);
}

async function startVite() {
  viteEnvironmentRoot = await mkdtemp(join(tmpdir(), "c6-vite-env-"));
  assert((await readdir(viteEnvironmentRoot)).length === 0, "Le répertoire envDir Vite temporaire n'est pas vide.");
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith("VITE_")) viteEnvironmentBefore.set(key, value);
    if (key.startsWith("VITE_")) delete process.env[key];
  }
  process.env.VITE_FACTORY_API_BASE = "http://localhost:8787";
  process.env.VITE_FACTORY_POLL_MS = "1000";
  const { createServer } = await import("vite");
  viteServer = await createServer({
    configFile: resolve(root, "vite.config.ts"),
    envDir: viteEnvironmentRoot,
    cacheDir: join(viteEnvironmentRoot, "cache"),
    server: { host: "127.0.0.1", port: 4176, strictPort: true },
  });
  await viteServer.listen();
}

async function restoreViteEnvironment() {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("VITE_")) delete process.env[key];
  }
  for (const [key, value] of viteEnvironmentBefore) process.env[key] = value;
}

async function run() {
  await assertPortsClosed("avant démarrage");
  profileRoot = await mkdtemp(join(tmpdir(), "c6-chrome-profile-"));
  screenshotRoot = await mkdtemp(join(tmpdir(), "c6-cockpit-screenshots-"));
  const env = {
    C6_PROOF_RUNTIME_TOKEN: runtimeToken,
  };
  launch("runtime-mock", ["exec", "node", "orchestration/evidence/c6-runtime-mock.mjs"], env);
  launch("gateway", ["exec", "node", "server/factoryState.ts"], {
    FACTORY_HOST: "127.0.0.1",
    FACTORY_PORT: "8787",
    FACTORY_CORS_ORIGIN: "http://localhost:4176",
    FACTORY_MISSIONS_READ_ENABLED: "true",
    FACTORY_MISSIONS_READ_BASE_URL: "http://127.0.0.1:8791",
    FACTORY_MISSIONS_READ_TOKEN: runtimeToken,
    FACTORY_MISSIONS_LOGIN_PASSWORD: password,
    FACTORY_MISSIONS_ALLOWED_ORIGINS: "http://localhost:4176",
  });
  await startVite();
  await waitFor("http://127.0.0.1:8791/healthz", "runtime mock");
  await waitFor("http://127.0.0.1:8787/healthz", "gateway");
  await waitFor("http://127.0.0.1:4176/", "Vite");
  process.stdout.write("READY frontend=http://localhost:4176 gateway=http://localhost:8787 runtime-mock=http://127.0.0.1:8791\n");
  await runBrowserAssertions();
}

process.on("SIGINT", () => { stopSignal ??= "SIGINT"; });
process.on("SIGTERM", () => { stopSignal ??= "SIGTERM"; });

try {
  await run();
} catch (error) {
  failure = error instanceof Error ? error : new Error(String(error));
  process.stderr.write(`FAIL C6 browser proof: ${failure.message}\n`);
} finally {
  if (browserSocket && browserSocket.readyState === WebSocket.OPEN) browserSocket.close();
  if (viteServer) await viteServer.close().catch((error) => { failure ??= error; });
  for (const child of children) {
    await stopChild(child).catch((error) => {
      process.stderr.write(`FAIL cleanup ${child.c6Label}: ${error instanceof Error ? error.message : String(error)}\n`);
      failure ??= error;
    });
  }
  await restoreViteEnvironment();
  await assertPortsClosed("après arrêt").catch((error) => { failure ??= error; });
  if (profileRoot) await rm(profileRoot, { recursive: true, force: true });
  if (viteEnvironmentRoot) await rm(viteEnvironmentRoot, { recursive: true, force: true });
  if (screenshotRoot && process.env.C6_KEEP_SCREENSHOTS === "1") {
    process.stdout.write(`SCREENSHOTS ${screenshotRoot}\n`);
  } else if (screenshotRoot) {
    await rm(screenshotRoot, { recursive: true, force: true });
  }
}

if (failure) process.exitCode = 1;
else if (stopSignal) process.exitCode = stopSignal === "SIGINT" ? 130 : 143;
else process.stdout.write("PASS preuve navigateur C6 complète\n");
