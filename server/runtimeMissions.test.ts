import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer, type Server } from "node:http";
import { proxyRuntimeMissions, readRuntimeMissionsConfig } from "./runtimeMissions.ts";

const token = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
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
    FACTORY_MISSIONS_ALLOWED_ORIGINS: "http://localhost:4176",
  }), /FACTORY_HOST=127\.0\.0\.1/);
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
    FACTORY_MISSIONS_ALLOWED_ORIGINS: "http://localhost:4176,http://localhost:4177",
  });
  assert.ok(configuration);

  const cockpit = createServer((request, response) => {
    void proxyRuntimeMissions(request, response, configuration);
  });
  servers.add(cockpit);
  await new Promise<void>((resolve) => cockpit.listen(0, "127.0.0.1", resolve));
  const cockpitPort = (cockpit.address() as { port: number }).port;
  const endpoint = `http://127.0.0.1:${cockpitPort}/api/missions?limit=8`;
  const allowedOrigin = "http://localhost:4176";

  const allowed = await fetch(endpoint, { headers: { Origin: allowedOrigin, Accept: "application/json" } });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("access-control-allow-origin"), allowedOrigin);
  const body = await allowed.text();
  assert.match(body, new RegExp(missionId));
  assert.doesNotMatch(body, /secret prompt|secret-session|0123456789/);
  assert.deepEqual(Object.keys(JSON.parse(body).missions[0]).sort(), [
    "attemptCount", "missionId", "projectId", "provider", "reviewLevel", "role", "status", "title", "updatedAt",
  ]);
  assert.equal(upstreamCalls, 1);

  const denied = await fetch(endpoint, { headers: { Origin: "https://attacker.example" } });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("access-control-allow-origin"), null);
  assert.equal(upstreamCalls, 1);

  includeInvalidMission = true;
  const malformed = await fetch(endpoint, { headers: { Origin: allowedOrigin } });
  assert.equal(malformed.status, 503);
  assert.doesNotMatch(await malformed.text(), /unknown|secret/);
});
