import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

export const MISSION_SESSION_COOKIE = "__Host-FactoryMissionSession";
export const MISSION_SESSION_TTL_SECONDS = 1_800;

const MISSION_SESSION_TTL_MS = MISSION_SESSION_TTL_SECONDS * 1_000;
const LOGIN_BODY_LIMIT_BYTES = 512;

export interface MissionSessions {
  authenticate(cookieHeader: string | undefined, now?: number): boolean;
  issue(password: string, now?: number): string | null;
  revoke(cookieHeader: string | undefined): void;
}

export function createMissionSessions(expectedPassword: string): MissionSessions {
  const expected = Buffer.from(expectedPassword);
  const sessions = new Map<string, number>();

  return {
    authenticate(cookieHeader: string | undefined, now = Date.now()): boolean {
      const token = readSessionToken(cookieHeader);
      if (token === null) return false;

      const key = digest(token);
      const expiresAt = sessions.get(key);
      if (expiresAt === undefined) return false;
      if (expiresAt <= now) {
        sessions.delete(key);
        return false;
      }
      return true;
    },
    issue(password: string, now = Date.now()): string | null {
      if (!matchesPassword(password, expected)) return null;
      for (const [key, expiresAt] of sessions) {
        if (expiresAt <= now) sessions.delete(key);
      }

      const token = randomBytes(32).toString("base64url");
      sessions.set(digest(token), now + MISSION_SESSION_TTL_MS);
      return token;
    },
    revoke(cookieHeader: string | undefined): void {
      const token = readSessionToken(cookieHeader);
      if (token !== null) sessions.delete(digest(token));
    },
  };
}

export async function handleMissionSessionRequest(
  request: IncomingMessage,
  response: ServerResponse,
  allowedOrigins: ReadonlySet<string>,
  sessions: MissionSessions,
): Promise<void> {
  const path = (request.url ?? "/").split("?", 1)[0];
  const origin = typeof request.headers.origin === "string"
    && allowedOrigins.has(request.headers.origin)
    ? request.headers.origin
    : null;

  if (origin === null) {
    return sendJson(response, 403, { error: { code: "MISSIONS_ORIGIN_FORBIDDEN" } });
  }
  if (request.method === "OPTIONS") {
    response.writeHead(204, sessionHeaders(origin, {
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Accept, Content-Type",
    }));
    response.end();
    return;
  }
  if (request.method !== "POST") {
    return sendJson(response, 405, { error: { code: "MISSIONS_METHOD_NOT_ALLOWED" } }, origin);
  }
  if (path === "/api/missions/session/logout") {
    sessions.revoke(request.headers.cookie);
    response.writeHead(200, {
      ...sessionHeaders(origin),
      "Set-Cookie": expiredMissionSessionCookie(),
    });
    response.end(JSON.stringify({ ok: true }));
    return;
  }
  if (path !== "/api/missions/session") {
    return sendJson(response, 404, { error: { code: "NOT_FOUND" } }, origin);
  }
  if (!isJsonRequest(request)) {
    return sendJson(response, 415, { error: { code: "JSON_REQUIRED" } }, origin);
  }

  const body = await readBody(request, LOGIN_BODY_LIMIT_BYTES);
  if (body === null) {
    return sendJson(response, 413, { error: { code: "REQUEST_TOO_LARGE" } }, origin);
  }

  let password: unknown;
  try {
    const parsed: unknown = JSON.parse(body);
    if (!isRecord(parsed) || Object.keys(parsed).length !== 1) {
      return sendJson(response, 400, { error: { code: "INVALID_LOGIN_REQUEST" } }, origin);
    }
    password = parsed.password;
  } catch {
    return sendJson(response, 400, { error: { code: "INVALID_LOGIN_REQUEST" } }, origin);
  }
  if (typeof password !== "string") {
    return sendJson(response, 400, { error: { code: "INVALID_LOGIN_REQUEST" } }, origin);
  }

  const token = sessions.issue(password);
  if (token === null) {
    return sendJson(response, 401, { error: { code: "MISSIONS_LOGIN_DENIED" } }, origin);
  }
  response.writeHead(200, {
    ...sessionHeaders(origin),
    "Set-Cookie": missionSessionCookie(token),
  });
  response.end(JSON.stringify({ ok: true }));
}

export function missionSessionCookie(token: string): string {
  return `${MISSION_SESSION_COOKIE}=${token}; Max-Age=${MISSION_SESSION_TTL_SECONDS}; Path=/; Secure; HttpOnly; SameSite=Strict`;
}

function expiredMissionSessionCookie(): string {
  return `${MISSION_SESSION_COOKIE}=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Strict`;
}

function readSessionToken(cookieHeader: string | undefined): string | null {
  if (!cookieHeader || cookieHeader.length > 8_192) return null;
  const matches = cookieHeader.split(";").map((part) => part.trim())
    .filter((part) => part.startsWith(`${MISSION_SESSION_COOKIE}=`));
  if (matches.length !== 1) return null;

  const token = matches[0].slice(MISSION_SESSION_COOKIE.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

function matchesPassword(candidate: string, expected: Buffer): boolean {
  const supplied = Buffer.from(candidate);
  const comparable = Buffer.alloc(expected.length);
  supplied.copy(comparable, 0, 0, expected.length);
  return timingSafeEqual(comparable, expected) && supplied.length === expected.length;
}

function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function isJsonRequest(request: IncomingMessage): boolean {
  return request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase() === "application/json";
}

async function readBody(request: IncomingMessage, maxBytes: number): Promise<string | null> {
  const contentLength = Number(request.headers["content-length"] ?? 0);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    request.resume();
    return null;
  }

  const chunks: Buffer[] = [];
  let byteLength = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    byteLength += buffer.byteLength;
    if (byteLength > maxBytes) {
      request.resume();
      return null;
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sessionHeaders(origin: string, extra: Record<string, string> = {}): Record<string, string> {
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
    : sessionHeaders(origin));
  response.end(JSON.stringify(body));
}
