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
  assert.ok(setCookie);
  assert.ok(setCookie.startsWith(`${MISSION_SESSION_COOKIE}=`));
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

test("relaye le détail v2 expurgé après authentification et refuse un filtre projet client", async () => {
  let upstreamCalls = 0;
  let invalidProof = false;
  let detailStatus = 200;
  const runtime = createServer((request, response) => {
    upstreamCalls += 1;
    assert.equal(request.headers.authorization, `Bearer ${token}`);
    const task = {
      missionId,
      projectId: "alpha",
      title: "Mission autorisée",
      role: "execute",
      status: "succeeded",
      provider: "codex",
      attemptCount: 2,
      reviewLevel: "cross",
      updatedAt: "2026-12-03T03:00:00.000Z",
      proofAvailable: true,
      prompt: "sensitive prompt",
      result: "sensitive result",
      token: "sensitive token",
      repositoryPath: "/Users/private/project",
    };
    const detail = request.url === `/v2/missions/${missionId}`;
    if (detail && detailStatus !== 200) {
      response.writeHead(detailStatus, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ missionId, message: "sensitive upstream detail error" }));
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(detail ? {
      cockpitContractVersion: 2,
      generatedAt: "2026-12-03T03:01:00.000Z",
      consistency: "consistent",
      task,
      historyAvailable: true,
      historyMayBeTruncated: false,
      attempts: [{ id: "sensitive attempt identifier", missionId, attemptNo: 1, provider: "codex", status: "failed",
        startedAt: "2026-12-03T02:00:00.000Z", finishedAt: "2026-12-03T02:01:00.000Z", fidelity: "observed",
        prompt: "must not leave gateway" }],
      events: [
        { id: "sensitive event identifier", missionId, kind: "task.interrupted", createdAt: "2026-12-03T02:01:10.000Z", attemptId: `${missionId}:1` },
        { id: "sensitive event identifier", missionId, kind: "task.requeued", createdAt: "2026-12-03T02:01:20.000Z", attemptId: `${missionId}:1` },
      ],
      recoveryEvidence: { status: "confirmed", interruptedAt: "2026-12-03T02:01:10.000Z", requeuedAt: "2026-12-03T02:01:20.000Z",
        interruptedAttemptNo: 1, resumedAttemptNo: 2, resumedAttemptStatus: "succeeded" },
      proof: { repositoryId: "alpha/repo", commitSha: "a".repeat(40),
        href: invalidProof ? "https://attacker.example/" : `https://github.com/alpha/repo/commit/${"a".repeat(40)}`,
        token: "must not leave gateway" },
      localPath: "/tmp/private",
    } : {
      cockpitContractVersion: 2,
      generatedAt: "2026-12-03T03:01:00.000Z",
      tasks: [task],
      nextCursor: null,
      prompt: "must not leave gateway",
    }));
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
    FACTORY_MISSIONS_ALLOWED_ORIGINS: "http://localhost:4176",
  });
  assert.ok(configuration);
  const sessions = createMissionSessions(configuration.loginPassword);
  const sessionId = sessions.issue(configuration.loginPassword);
  assert.ok(sessionId);
  const cockpit = createServer((request, response) => {
    void proxyRuntimeMissions(request, response, configuration, sessions);
  });
  servers.add(cockpit);
  await new Promise<void>((resolve) => cockpit.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(cockpit.address() as { port: number }).port}`;
  const headers = { Origin: "http://localhost:4176", Cookie: `__Host-FactoryMissionSession=${sessionId}` };

  const listResponse = await fetch(`${base}/api/missions/v2?limit=1`, { headers });
  assert.equal(listResponse.status, 200);
  const listBody = await listResponse.text();
  assert.match(listBody, /"cockpitContractVersion":2/);
  assert.doesNotMatch(listBody, /sensitive prompt|sensitive result|sensitive token|repositoryPath/);
  assert.equal(JSON.parse(listBody).missions[0].proofAvailable, true);
  assert.equal(upstreamCalls, 1);

  const detailResponse = await fetch(`${base}/api/missions/v2/${missionId}`, { headers });
  assert.equal(detailResponse.status, 200);
  const detailBody = await detailResponse.text();
  assert.match(detailBody, /task\.interrupted/);
  assert.match(detailBody, /task\.requeued/);
  assert.match(detailBody, /https:\/\/github\.com\/alpha\/repo\/commit/);
  assert.doesNotMatch(detailBody, /sensitive prompt|sensitive result|sensitive token|sensitive (?:attempt|event) identifier|repositoryPath|localPath|\/tmp\/private|must not leave gateway/);
  const detail = JSON.parse(detailBody);
  assert.deepEqual(Object.keys(detail).sort(), [
    "attempts", "cockpitContractVersion", "consistency", "events", "generatedAt", "historyAvailable",
    "historyMayBeTruncated", "proof", "recoveryEvidence", "task",
  ]);
  assert.deepEqual(Object.keys(detail.attempts[0]).sort(), [
    "attemptNo", "fidelity", "finishedAt", "missionId", "provider", "startedAt", "status",
  ]);
  assert.deepEqual(detail.events[0], {
    missionId,
    kind: "task.interrupted",
    createdAt: "2026-12-03T02:01:10.000Z",
    attemptNo: 1,
  });
  assert.equal(detailBody.includes("attemptId"), false);
  assert.equal(detailBody.includes(`${missionId}:1`), false);
  assert.equal(upstreamCalls, 2);

  const projectFilter = await fetch(`${base}/api/missions/v2?limit=1&projectId=alpha`, { headers });
  assert.equal(projectFilter.status, 400);
  assert.equal(upstreamCalls, 2);

  invalidProof = true;
  const refusedProof = await fetch(`${base}/api/missions/v2/${missionId}`, { headers });
  assert.equal(refusedProof.status, 503);
  assert.doesNotMatch(await refusedProof.text(), /attacker|sensitive|token/);
  assert.equal(upstreamCalls, 3);

  detailStatus = 404;
  const inaccessibleDetail = await fetch(`${base}/api/missions/v2/${missionId}`, { headers });
  assert.equal(inaccessibleDetail.status, 404);
  const inaccessibleBody = await inaccessibleDetail.text();
  assert.deepEqual(JSON.parse(inaccessibleBody), {
    error: { code: "MISSIONS_DETAIL_NOT_FOUND_OR_INACCESSIBLE" },
  });
  assert.doesNotMatch(inaccessibleBody, new RegExp(missionId));
  assert.doesNotMatch(inaccessibleBody, /sensitive upstream detail error/);
  assert.equal(upstreamCalls, 4);

  detailStatus = 503;
  const unavailableDetail = await fetch(`${base}/api/missions/v2/${missionId}`, { headers });
  assert.equal(unavailableDetail.status, 503);
  assert.deepEqual(JSON.parse(await unavailableDetail.text()), {
    error: { code: "MISSIONS_SOURCE_UNAVAILABLE" },
  });
  assert.equal(upstreamCalls, 5);
});
