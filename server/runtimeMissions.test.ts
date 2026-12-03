import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import { createServer, type Server } from "node:http";
import {
  createMissionSessions,
  handleMissionSessionRequest,
  MISSION_SESSION_COOKIE,
  MISSION_SESSION_TTL_SECONDS,
} from "./missionSessions.ts";
import { proxyRuntimeMissions, readRuntimeMissionsConfig } from "./runtimeMissions.ts";

const token = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
const loginPassword = randomBytes(32).toString("base64url");
const missionId = "123e4567-e89b-12d3-a456-426614174000";
const servers = new Set<Server>();

after(async () => {
  await Promise.all([...servers].map((server) => new Promise<void>((resolve) => {
    server.close(() => resolve());
  })));
});

test("désactive le relais par défaut et refuse une exposition réseau", () => {
  assert.equal(readRuntimeMissionsConfig({}), null);
  assert.throws(() => readRuntimeMissionsConfig({
    FACTORY_MISSIONS_READ_ENABLED: "true",
    FACTORY_HOST: "0.0.0.0",
    FACTORY_MISSIONS_READ_TOKEN: token,
    FACTORY_MISSIONS_LOGIN_PASSWORD: loginPassword,
    FACTORY_MISSIONS_ALLOWED_ORIGINS: "http://localhost:4176",
  }), /FACTORY_HOST=127\.0\.0\.1/);
  assert.throws(() => readRuntimeMissionsConfig({
    FACTORY_MISSIONS_READ_ENABLED: "true",
    FACTORY_HOST: "127.0.0.1",
    FACTORY_MISSIONS_READ_TOKEN: token,
    FACTORY_MISSIONS_LOGIN_PASSWORD: "short-password",
    FACTORY_MISSIONS_ALLOWED_ORIGINS: "http://localhost:4176",
  }), /mot de passe local aléatoire/);
});

test("les sessions expirent après 30 minutes et rejettent un mot de passe invalide", () => {
  const sessions = createMissionSessions(loginPassword);
  const issuedAt = 1_000;
  const session = sessions.issue(loginPassword, issuedAt);
  assert.ok(session);
  const cookie = `${MISSION_SESSION_COOKIE}=${session}`;

  assert.equal(sessions.authenticate(cookie, issuedAt), true);
  assert.equal(sessions.authenticate(cookie, issuedAt + MISSION_SESSION_TTL_SECONDS * 1_000 - 1), true);
  assert.equal(sessions.authenticate(cookie, issuedAt + MISSION_SESSION_TTL_SECONDS * 1_000), false);
  assert.equal(sessions.issue("wrong", issuedAt), null);
});

test("transmet le jeton côté serveur et ne renvoie que le résumé autorisé", async () => {
  let upstreamCalls = 0;
  let includeInvalidMission = false;
  const runtime = createServer((request, response) => {
    upstreamCalls += 1;
    assert.equal(request.headers.authorization, `Bearer ${token}`);
    const mission = {
      missionId,
      projectId: "alpha",
      title: "Mission autorisée",
      role: "execute",
      status: includeInvalidMission ? "unknown" : "running",
      provider: "codex",
      attemptCount: 2,
      reviewLevel: "cross",
      updatedAt: "2026-12-03T03:00:00.000Z",
      prompt: "secret prompt",
      sessionId: "secret-session",
    };
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ cockpitContractVersion: 1, tasks: [mission] }));
  });
  servers.add(runtime);
  await new Promise<void>((resolve) => runtime.listen(0, "127.0.0.1", resolve));
  const runtimePort = (runtime.address() as { port: number }).port;
  const configuration = readRuntimeMissionsConfig({
    FACTORY_MISSIONS_READ_ENABLED: "true",
    FACTORY_HOST: "127.0.0.1",
    FACTORY_MISSIONS_READ_BASE_URL: `http://127.0.0.1:${runtimePort}`,
    FACTORY_MISSIONS_READ_TOKEN: token,
    FACTORY_MISSIONS_LOGIN_PASSWORD: loginPassword,
    FACTORY_MISSIONS_ALLOWED_ORIGINS: "http://localhost:4176,http://localhost:4177",
  });
  assert.ok(configuration);
  const sessions = createMissionSessions(configuration.loginPassword);

  const cockpit = createServer((request, response) => {
    if (request.url === "/api/missions/session") {
      void handleMissionSessionRequest(request, response, configuration.allowedOrigins, sessions);
      return;
    }
    if (request.url === "/api/missions/session/logout") {
      void handleMissionSessionRequest(request, response, configuration.allowedOrigins, sessions);
      return;
    }
    void proxyRuntimeMissions(request, response, configuration, sessions);
  });
  servers.add(cockpit);
  await new Promise<void>((resolve) => cockpit.listen(0, "127.0.0.1", resolve));
  const cockpitPort = (cockpit.address() as { port: number }).port;
  const endpoint = `http://127.0.0.1:${cockpitPort}/api/missions?limit=8`;
  const allowedOrigin = "http://localhost:4176";

  const unauthenticated = await fetch(endpoint, { headers: { Origin: allowedOrigin, Accept: "application/json" } });
  assert.equal(unauthenticated.status, 401);
  assert.equal(JSON.parse(await unauthenticated.text()).error.code, "MISSIONS_AUTH_REQUIRED");
  assert.equal(upstreamCalls, 0);

  const deniedLogin = await fetch(`http://127.0.0.1:${cockpitPort}/api/missions/session`, {
    method: "POST",
    headers: { Origin: allowedOrigin, "Content-Type": "application/json" },
    body: JSON.stringify({ password: "wrong" }),
  });
  assert.equal(deniedLogin.status, 401);
  assert.equal(deniedLogin.headers.get("set-cookie"), null);

  const oversizedLogin = await fetch(`http://127.0.0.1:${cockpitPort}/api/missions/session`, {
    method: "POST",
    headers: { Origin: allowedOrigin, "Content-Type": "application/json" },
    body: JSON.stringify({ password: "x".repeat(600) }),
  });
  assert.equal(oversizedLogin.status, 413);
  assert.equal(oversizedLogin.headers.get("set-cookie"), null);

  const forgedOriginLogin = await fetch(`http://127.0.0.1:${cockpitPort}/api/missions/session`, {
    method: "POST",
    headers: { Origin: "https://attacker.example", "Content-Type": "application/json" },
    body: JSON.stringify({ password: loginPassword }),
  });
  assert.equal(forgedOriginLogin.status, 403);
  assert.equal(forgedOriginLogin.headers.get("set-cookie"), null);

  const login = await fetch(`http://127.0.0.1:${cockpitPort}/api/missions/session`, {
    method: "POST",
    headers: { Origin: allowedOrigin, "Content-Type": "application/json" },
    body: JSON.stringify({ password: loginPassword }),
  });
  assert.equal(login.status, 200);
  assert.equal(login.headers.get("access-control-allow-credentials"), "true");
  const setCookie = login.headers.get("set-cookie");
  assert.ok(setCookie?.startsWith(`${MISSION_SESSION_COOKIE}=`));
  assert.match(setCookie, /; Secure;/);
  assert.match(setCookie, /; HttpOnly;/);
  assert.match(setCookie, /; Max-Age=1800;/);
  assert.match(setCookie, /; SameSite=Strict$/);
  assert.doesNotMatch(setCookie, /; Domain=/i);
  assert.deepEqual(await login.json(), { ok: true });
  const sessionCookie = setCookie.split(";", 1)[0];

  const allowed = await fetch(endpoint, {
    headers: { Origin: allowedOrigin, Cookie: sessionCookie, Accept: "application/json" },
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("access-control-allow-origin"), allowedOrigin);
  const body = await allowed.text();
  assert.match(body, new RegExp(missionId));
  assert.doesNotMatch(body, /secret prompt|secret-session|0123456789/);
  assert.deepEqual(Object.keys(JSON.parse(body).missions[0]).sort(), [
    "attemptCount", "missionId", "projectId", "provider", "reviewLevel", "role", "status", "title", "updatedAt",
  ]);
  assert.equal(upstreamCalls, 1);

  const denied = await fetch(endpoint, { headers: { Origin: "https://attacker.example", Cookie: sessionCookie } });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("access-control-allow-origin"), null);
  assert.equal(upstreamCalls, 1);

  includeInvalidMission = true;
  const malformed = await fetch(endpoint, { headers: { Origin: allowedOrigin, Cookie: sessionCookie } });
  assert.equal(malformed.status, 503);
  assert.doesNotMatch(await malformed.text(), /unknown|secret/);

  const logout = await fetch(`http://127.0.0.1:${cockpitPort}/api/missions/session/logout`, {
    method: "POST",
    headers: { Origin: allowedOrigin, Cookie: sessionCookie },
  });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get("set-cookie") ?? "", /Max-Age=0/);
  const afterLogout = await fetch(endpoint, {
    headers: { Origin: allowedOrigin, Cookie: sessionCookie, Accept: "application/json" },
  });
  assert.equal(afterLogout.status, 401);
  assert.equal(upstreamCalls, 2);
});
