import type { IncomingMessage, ServerResponse } from "node:http";
import type { MissionSessions } from "./missionSessions.ts";

const TOKEN_PATTERN = /^[A-Za-z0-9._~-]{32,256}$/;
const PROJECT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMMIT_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const MISSION_STATUSES = new Set([
  "preparing", "queued", "running", "retrying", "succeeded", "failed", "cancelled",
]);
/** Valeurs réellement émises par le runtime (`ReviewLevel` : "none" | "cross" | "opus"). */
const REVIEW_LEVELS = new Set(["none", "cross", "opus"]);

/**
 * Contrat v2 : `null` est autorisé. Une valeur textuelle hors runtime élargit
 * le type à `string | null` (cas `reviewLevelV2` de `toMissionSummary`) mais
 * n'est jamais relayée telle quelle ; la mission est marquée `reviewLevel`
 * inconnue (`null`) au lieu de faire tomber la liste ou le détail.
 */
function parseReviewLevelV2(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw new Error("Invalid runtime mission summary.");
  return REVIEW_LEVELS.has(value) ? value : null;
}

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

export interface RuntimeMissionSummaryV2 extends Omit<RuntimeMissionSummary, "provider" | "reviewLevel"> {
  provider: string | null;
  reviewLevel: string | null;
  proofAvailable: boolean;
}

type RuntimeMissionSummaryBase = Omit<RuntimeMissionSummaryV2, "proofAvailable">;

interface MissionRequestTarget {
  version: 1 | 2;
  kind: "list" | "detail";
  limit?: number;
  cursor?: string;
  missionId?: string;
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

  const target = parseMissionTarget(request.url ?? "");
  if (target === null) {
    sendJson(response, 400, { error: { code: "MISSIONS_QUERY_INVALID" } }, allowedOrigin);
    return;
  }

  try {
    let upstreamPath: string;
    if (target.version === 1) {
      upstreamPath = "/v1/missions";
    } else if (target.kind === "list") {
      upstreamPath = "/v2/missions";
    } else {
      upstreamPath = `/v2/missions/${target.missionId}`;
    }
    const url = new URL(upstreamPath, configuration.runtimeBaseUrl);
    if (target.kind === "list") {
      url.searchParams.set("limit", String(target.limit));
      if (target.cursor) url.searchParams.set("cursor", target.cursor);
    }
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
    if (target.version === 1) {
      const missions = toMissionSummaries(payload);
      if (missions.length > (target.limit ?? 8)) throw new Error("Runtime response exceeded the requested page size.");
      sendJson(response, 200, {
        source: "agent-runtime",
        generatedAt: new Date().toISOString(),
        missions,
      }, allowedOrigin);
      return;
    }

    if (target.kind === "list") {
      const missions = toMissionSummariesV2(payload);
      if (missions.length > (target.limit ?? 8)) throw new Error("Runtime response exceeded the requested page size.");
      sendJson(response, 200, {
        cockpitContractVersion: 2,
        source: "agent-runtime",
        generatedAt: new Date().toISOString(),
        missions,
      }, allowedOrigin);
      return;
    }
    sendJson(response, 200, toMissionDetailV2(payload, target.missionId ?? ""), allowedOrigin);
  } catch {
    sendJson(response, 503, { error: { code: "MISSIONS_SOURCE_UNAVAILABLE" } }, allowedOrigin);
  }
}

function parseMissionTarget(requestTarget: string): MissionRequestTarget | null {
  if (!requestTarget.startsWith("/api/missions")) return null;
  let url: URL;
  try {
    url = new URL(requestTarget, "http://127.0.0.1");
  } catch {
    return null;
  }
  if (url.origin !== "http://127.0.0.1" || url.hash !== "") {
    return null;
  }

  let listVersion: 1 | 2 | null = null;
  if (url.pathname === "/api/missions") listVersion = 1;
  else if (url.pathname === "/api/missions/v2") listVersion = 2;
  if (listVersion !== null) {
    const allowedKeys = listVersion === 1 ? new Set(["limit"]) : new Set(["limit", "cursor"]);
    const seen = new Set<string>();
    for (const key of url.searchParams.keys()) {
      if (!allowedKeys.has(key) || seen.has(key) || url.searchParams.getAll(key).length !== 1) return null;
      seen.add(key);
    }
    const rawLimit = url.searchParams.get("limit");
    const limit = rawLimit === null ? 8 : Number(rawLimit);
    if (rawLimit !== null && !/^[1-9]\d*$/.test(rawLimit)) return null;
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) return null;
    const cursor = url.searchParams.get("cursor") ?? undefined;
    if (cursor !== undefined && (cursor.length === 0 || cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor))) return null;
    return { version: listVersion, kind: "list", limit, ...(cursor ? { cursor } : {}) };
  }

  const detail = url.pathname.match(/^\/api\/missions\/v2\/([0-9a-f-]{36})$/i);
  if (detail === null || !UUID_PATTERN.test(detail[1] ?? "") || url.search !== "") return null;
  return { version: 2, kind: "detail", missionId: detail[1] };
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

function toMissionSummariesV2(payload: unknown): RuntimeMissionSummaryV2[] {
  if (
    !isRecord(payload)
    || payload.cockpitContractVersion !== 2
    || !isIsoDate(payload.generatedAt)
    || !Array.isArray(payload.tasks)
  ) throw new Error("Runtime response does not match cockpit contract v2.");
  const ids = new Set<string>();
  return payload.tasks.map((value: unknown) => {
    if (!isRecord(value)) throw new Error("Invalid runtime mission.");
    const summary = toMissionSummaryV2(value);
    if (ids.has(summary.missionId)) throw new Error("Duplicate runtime mission.");
    ids.add(summary.missionId);
    return summary;
  });
}

function toMissionSummaryV2(value: Record<string, unknown>): RuntimeMissionSummaryV2 {
  const summary = toMissionSummary(value);
  if (typeof value.proofAvailable !== "boolean") throw new Error("Invalid proof availability.");
  return { ...summary, proofAvailable: value.proofAvailable };
}

function toMissionSummary(value: Record<string, unknown>): RuntimeMissionSummaryBase {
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
    || typeof projectId !== "string"
    || !PROJECT_ID_PATTERN.test(projectId)
    || typeof title !== "string"
    || title.trim().length === 0
    || title.length > 140
    || typeof role !== "string"
    || !["plan", "execute", "review"].includes(role)
    || typeof status !== "string"
    || !MISSION_STATUSES.has(status)
    || (provider !== null && (typeof provider !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(provider)))
    || !Number.isSafeInteger(attemptCount)
    || (attemptCount as number) < 0
    || (attemptCount as number) > 1_000
    || (reviewLevel !== null && typeof reviewLevel !== "string")
    || !isIsoDate(updatedAt)
  ) throw new Error("Invalid runtime mission summary.");
  return {
    missionId,
    projectId,
    title,
    role,
    status,
    provider: provider as string | null,
    attemptCount: attemptCount as number,
    reviewLevel: parseReviewLevelV2(reviewLevel),
    updatedAt,
  };
}

function toMissionDetailV2(payload: unknown, expectedMissionId: string): Record<string, unknown> {
  if (
    !isRecord(payload)
    || payload.cockpitContractVersion !== 2
    || !isIsoDate(payload.generatedAt)
    || (payload.consistency !== "consistent" && payload.consistency !== "refreshing")
    || typeof payload.historyAvailable !== "boolean"
    || typeof payload.historyMayBeTruncated !== "boolean"
    || !Array.isArray(payload.attempts)
    || payload.attempts.length > 100
    || !Array.isArray(payload.events)
    || payload.events.length > 100
  ) throw new Error("Runtime response does not match cockpit detail v2.");
  const taskValue = isRecord(payload.task) ? payload.task : null;
  if (taskValue === null) throw new Error("Invalid runtime task.");
  const task = toMissionSummaryV2(taskValue);
  if (task.missionId !== expectedMissionId) throw new Error("Runtime returned a different mission.");
  const attempts = payload.attempts.map((value: unknown) => toMissionAttemptV2(value, expectedMissionId));
  const events = payload.events.map((value: unknown) => toMissionEventV2(value, expectedMissionId));
  const recoveryEvidence = toRecoveryEvidenceV2(payload.recoveryEvidence);
  const proof = toProofReferenceV2(payload.proof);
  if ((proof !== null) !== task.proofAvailable) throw new Error("Inconsistent runtime proof metadata.");
  return {
    cockpitContractVersion: 2,
    generatedAt: payload.generatedAt,
    consistency: payload.consistency,
    task,
    historyAvailable: payload.historyAvailable,
    historyMayBeTruncated: payload.historyMayBeTruncated,
    attempts,
    events,
    recoveryEvidence,
    proof,
  };
}

function toMissionAttemptV2(value: unknown, missionId: string): Record<string, unknown> {
  if (!isRecord(value)
    || value.missionId !== missionId
    || !Number.isSafeInteger(value.attemptNo)
    || (value.attemptNo as number) < 1
    || (value.provider !== null && (typeof value.provider !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(value.provider)))
    || !["running", "succeeded", "failed", "cancelled"].includes(String(value.status))
    || !isOptionalIsoDate(value.startedAt)
    || !isOptionalIsoDate(value.finishedAt)
    || !["observed", "reconstructed", "partial"].includes(String(value.fidelity))) {
    throw new Error("Invalid runtime attempt.");
  }
  return {
    missionId,
    attemptNo: value.attemptNo,
    provider: value.provider,
    status: value.status,
    startedAt: value.startedAt,
    finishedAt: value.finishedAt,
    fidelity: value.fidelity,
  };
}

function toMissionEventV2(value: unknown, missionId: string): Record<string, unknown> {
  if (!isRecord(value)
    || value.missionId !== missionId
    || typeof value.kind !== "string"
    || !/^task\.[a-z.]+$/.test(value.kind)
    || !isIsoDate(value.createdAt)) throw new Error("Invalid runtime event.");
  const attemptId = value.attemptId;
  if (attemptId !== null && (typeof attemptId !== "string" || !new RegExp(`^${missionId}:[1-9]\\d{0,4}$`, "i").test(attemptId))) {
    throw new Error("Invalid runtime event attempt.");
  }
  return { missionId, kind: value.kind, createdAt: value.createdAt, attemptId };
}

function toRecoveryEvidenceV2(value: unknown): Record<string, unknown> {
  if (!isRecord(value)
    || !["confirmed", "requeued", "unknown"].includes(String(value.status))
    || !isOptionalIsoDate(value.interruptedAt)
    || !isOptionalIsoDate(value.requeuedAt)
    || !isNullablePositiveInt(value.interruptedAttemptNo)
    || !isNullablePositiveInt(value.resumedAttemptNo)
    || !(value.resumedAttemptStatus === null
      || ["running", "succeeded", "failed", "cancelled"].includes(String(value.resumedAttemptStatus)))) {
    throw new Error("Invalid runtime recovery evidence.");
  }
  const allowedReasons = ["history_unavailable", "history_truncated", "not_observed"];
  if (value.reason !== undefined && !allowedReasons.includes(String(value.reason))) throw new Error("Invalid recovery reason.");
  return {
    status: value.status,
    interruptedAt: value.interruptedAt,
    requeuedAt: value.requeuedAt,
    interruptedAttemptNo: value.interruptedAttemptNo,
    resumedAttemptNo: value.resumedAttemptNo,
    resumedAttemptStatus: value.resumedAttemptStatus,
    ...(value.reason === undefined ? {} : { reason: value.reason }),
  };
}

function toProofReferenceV2(value: unknown): Record<string, unknown> | null {
  if (value === null) return null;
  if (!isRecord(value)
    || typeof value.repositoryId !== "string"
    || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value.repositoryId)
    || typeof value.commitSha !== "string"
    || !COMMIT_PATTERN.test(value.commitSha)
    || typeof value.href !== "string") throw new Error("Invalid runtime proof reference.");
  const url = new URL(value.href);
  const match = url.href.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/commit\/([0-9a-f]{40}|[0-9a-f]{64})$/i);
  if (
    url.protocol !== "https:"
    || url.hostname !== "github.com"
    || url.username !== ""
    || url.password !== ""
    || url.search !== ""
    || url.hash !== ""
    || match?.[1] !== value.repositoryId
    || match?.[2]?.toLowerCase() !== value.commitSha.toLowerCase()
  ) throw new Error("Runtime proof destination is not canonical.");
  return { repositoryId: value.repositoryId, commitSha: value.commitSha, href: url.href };
}

function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isOptionalIsoDate(value: unknown): value is string | null {
  return value === null || isIsoDate(value);
}

function isNullablePositiveInt(value: unknown): value is number | null {
  return value === null || (Number.isSafeInteger(value) && (value as number) >= 1);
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
