import type { IncomingMessage, ServerResponse } from "node:http";
import type { MissionSessions } from "./missionSessions.ts";

const TOKEN_PATTERN = /^[A-Za-z0-9._~-]{32,256}$/;
const PROJECT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MISSION_STATUSES = new Set([
  "preparing", "queued", "running", "retrying", "succeeded", "failed", "cancelled",
]);
const REVIEW_LEVELS = new Set(["none", "light", "cross", "full"]);

export interface RuntimeMissionSummary {
  missionId: string;
  projectId: string;
  title: string;
  role: string;
  status: string;
  provider: string;
  attemptCount: number;
  reviewLevel: string;
  updatedAt: string;
}

export interface RuntimeMissionsConfig {
  runtimeBaseUrl: URL;
  token: string;
  loginPassword: string;
  allowedOrigins: ReadonlySet<string>;
}

export function readRuntimeMissionsConfig(
  environment: NodeJS.ProcessEnv = process.env,
): RuntimeMissionsConfig | null {
  const enabled = environment.FACTORY_MISSIONS_READ_ENABLED?.trim().toLowerCase();
  if (enabled === undefined || enabled === "" || enabled === "false") return null;
  if (enabled !== "true") {
    throw new Error("FACTORY_MISSIONS_READ_ENABLED doit valoir true ou false.");
  }

  const serverHost = environment.FACTORY_HOST?.trim() || "127.0.0.1";
  if (serverHost !== "127.0.0.1") {
    throw new Error("Le relais des missions exige FACTORY_HOST=127.0.0.1.");
  }

  const token = environment.FACTORY_MISSIONS_READ_TOKEN?.trim() ?? "";
  if (!TOKEN_PATTERN.test(token)) {
    throw new Error("Le relais des missions exige un jeton runtime valide.");
  }

  const loginPassword = environment.FACTORY_MISSIONS_LOGIN_PASSWORD?.trim() ?? "";
  if (Buffer.byteLength(loginPassword) < 32 || Buffer.byteLength(loginPassword) > 256) {
    throw new Error("Le relais des missions exige un mot de passe local aléatoire de 32 à 256 octets.");
  }

  const rawBaseUrl = environment.FACTORY_MISSIONS_READ_BASE_URL?.trim() || "http://127.0.0.1:8791";
  const runtimeBaseUrl = new URL(rawBaseUrl);
  if (
    runtimeBaseUrl.protocol !== "http:"
    || runtimeBaseUrl.hostname !== "127.0.0.1"
    || runtimeBaseUrl.username !== ""
    || runtimeBaseUrl.password !== ""
    || runtimeBaseUrl.pathname !== "/"
    || runtimeBaseUrl.search !== ""
    || runtimeBaseUrl.hash !== ""
  ) {
    throw new Error("Le relais des missions doit viser une URL HTTP loopback sans chemin ni identifiants.");
  }

  const rawOrigins = environment.FACTORY_MISSIONS_ALLOWED_ORIGINS?.trim() ?? "";
  const allowedOrigins = rawOrigins.split(",").map((origin) => origin.trim());
  if (
    rawOrigins === ""
    || allowedOrigins.some((origin) => !isAllowedLocalOrigin(origin))
    || new Set(allowedOrigins).size !== allowedOrigins.length
  ) {
    throw new Error("Le relais des missions exige des origines locales exactes et uniques.");
  }

  return { runtimeBaseUrl, token, loginPassword, allowedOrigins: new Set(allowedOrigins) };
}

export async function proxyRuntimeMissions(
  request: IncomingMessage,
  response: ServerResponse,
  configuration: RuntimeMissionsConfig,
  sessions: MissionSessions,
): Promise<void> {
  const requestOrigin = request.headers.origin;
  const allowedOrigin = typeof requestOrigin === "string"
    && configuration.allowedOrigins.has(requestOrigin)
    ? requestOrigin
    : null;

  if (allowedOrigin === null) {
    sendJson(response, 403, { error: { code: "MISSIONS_ORIGIN_FORBIDDEN" } });
    return;
  }
  if (request.method === "OPTIONS") {
    response.writeHead(204, missionHeaders(allowedOrigin, {
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Accept, Content-Type",
    }));
    response.end();
    return;
  }
  if (!sessions.authenticate(request.headers.cookie)) {
    sendJson(response, 401, { error: { code: "MISSIONS_AUTH_REQUIRED" } }, allowedOrigin);
    return;
  }
  if (request.method !== "GET") {
    sendJson(response, 405, { error: { code: "MISSIONS_METHOD_NOT_ALLOWED" } }, allowedOrigin);
    return;
  }
  if (hasRequestBody(request)) {
    sendJson(response, 400, { error: { code: "MISSIONS_BODY_NOT_ALLOWED" } }, allowedOrigin);
    return;
  }

  const limit = parseLimit(request.url ?? "");
  if (limit === null) {
    sendJson(response, 400, { error: { code: "MISSIONS_QUERY_INVALID" } }, allowedOrigin);
    return;
  }

  try {
    const url = new URL("/v1/missions", configuration.runtimeBaseUrl);
    url.searchParams.set("limit", String(limit));
    const upstream = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${configuration.token}`,
      },
      signal: AbortSignal.timeout(3_000),
    });
    if (!upstream.ok) {
      sendJson(response, 503, { error: { code: "MISSIONS_SOURCE_UNAVAILABLE" } }, allowedOrigin);
      return;
    }

    const payload: unknown = await upstream.json();
    const missions = toMissionSummaries(payload);
    if (missions.length > limit) {
      throw new Error("Runtime response exceeded the requested page size.");
    }
    sendJson(response, 200, {
      source: "agent-runtime",
      generatedAt: new Date().toISOString(),
      missions,
    }, allowedOrigin);
  } catch {
    sendJson(response, 503, { error: { code: "MISSIONS_SOURCE_UNAVAILABLE" } }, allowedOrigin);
  }
}

function parseLimit(requestTarget: string): number | null {
  if (!requestTarget.startsWith("/api/missions")) return null;
  let url: URL;
  try {
    url = new URL(requestTarget, "http://127.0.0.1");
  } catch {
    return null;
  }
  if (url.origin !== "http://127.0.0.1" || url.pathname !== "/api/missions" || url.hash !== "") {
    return null;
  }
  for (const key of url.searchParams.keys()) {
    if (key !== "limit" || url.searchParams.getAll(key).length !== 1) return null;
  }
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null ? 8 : Number(rawLimit);
  if (rawLimit !== null && !/^[1-9]\d*$/.test(rawLimit)) return null;
  return Number.isInteger(limit) && limit >= 1 && limit <= 50 ? limit : null;
}

function toMissionSummaries(payload: unknown): RuntimeMissionSummary[] {
  if (!isRecord(payload) || payload.cockpitContractVersion !== 1 || !Array.isArray(payload.tasks)) {
    throw new Error("Runtime response does not match the cockpit contract.");
  }
  const ids = new Set<string>();
  return payload.tasks.map((value: unknown) => {
    if (!isRecord(value)) throw new Error("Invalid runtime mission.");
    const missionId = value.missionId;
    const projectId = value.projectId;
    const title = value.title;
    const role = value.role;
    const status = value.status;
    const provider = value.provider;
    const attemptCount = value.attemptCount;
    const reviewLevel = value.reviewLevel;
    const updatedAt = value.updatedAt;
    if (
      typeof missionId !== "string"
      || !UUID_PATTERN.test(missionId)
      || ids.has(missionId)
      || typeof projectId !== "string"
      || !PROJECT_ID_PATTERN.test(projectId)
      || typeof title !== "string"
      || title.trim().length === 0
      || title.length > 140
      || typeof role !== "string"
      || !["plan", "execute", "review"].includes(role)
      || typeof status !== "string"
      || !MISSION_STATUSES.has(status)
      || typeof provider !== "string"
      || !/^[a-z][a-z0-9-]{0,31}$/.test(provider)
      || !Number.isSafeInteger(attemptCount)
      || (attemptCount as number) < 0
      || (attemptCount as number) > 1_000
      || typeof reviewLevel !== "string"
      || !REVIEW_LEVELS.has(reviewLevel)
      || typeof updatedAt !== "string"
      || !Number.isFinite(Date.parse(updatedAt))
    ) {
      throw new Error("Invalid runtime mission summary.");
    }
    ids.add(missionId);
    return { missionId, projectId, title, role, status, provider, attemptCount: attemptCount as number, reviewLevel, updatedAt };
  });
}

function isAllowedLocalOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (
      url.origin === origin
      && (url.protocol === "http:" || url.protocol === "https:")
      && ["localhost", "127.0.0.1"].includes(url.hostname)
      && url.username === ""
      && url.password === ""
      && url.pathname === "/"
      && url.search === ""
      && url.hash === ""
    );
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasRequestBody(request: IncomingMessage): boolean {
  const contentLength = request.headers["content-length"];
  return request.headers["transfer-encoding"] !== undefined
    || (contentLength !== undefined && contentLength !== "0");
}

function missionHeaders(origin: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
    "Vary": "Origin",
    ...extra,
  };
}

function sendJson(
  response: ServerResponse,
  statusCode: number,
  body: unknown,
  origin: string | null = null,
): void {
  response.writeHead(statusCode, origin === null
    ? { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
    : missionHeaders(origin));
  response.end(statusCode === 204 ? undefined : JSON.stringify(body));
}
