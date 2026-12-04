import { createServer } from "node:http";

const token = process.env.C6_PROOF_RUNTIME_TOKEN;
let authenticatedRequests = 0;
let available = true;
let missionStatus = "succeeded";
let attemptCount = 2;
const missionId = "123e4567-e89b-12d3-a456-426614174000";
const commitSha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
if (!token || token.length < 32) {
  throw new Error("C6_PROOF_RUNTIME_TOKEN must be a synthetic token of at least 32 characters.");
}

const server = createServer((request, response) => {
  if (request.method === "GET" && request.url === "/healthz") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ ok: true, source: "synthetic-c6-proof" }));
    return;
  }

  if (request.method === "POST" && request.url === "/__test/control") {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      try {
        const state = JSON.parse(body);
        if (typeof state.available === "boolean") available = state.available;
        if (state.status === "running" || state.status === "succeeded") missionStatus = state.status;
        if (Number.isSafeInteger(state.attemptCount) && state.attemptCount >= 0) attemptCount = state.attemptCount;
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ ok: true }));
      } catch {
        response.writeHead(400, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: "invalid_test_control" }));
      }
    });
    return;
  }

  if (request.method !== "GET" || !request.url?.startsWith("/v2/missions")) {
    response.writeHead(404);
    response.end();
    return;
  }
  if (request.headers.authorization !== `Bearer ${token}`) {
    response.writeHead(401, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: "synthetic_token_required" }));
    return;
  }

  authenticatedRequests += 1;
  if (!available) {
    response.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify({ error: "synthetic_source_unavailable" }));
    return;
  }
  response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  const task = {
      missionId,
      projectId: "c6-proof",
      title: "Synthetic browser proof mission",
      role: "execute",
      status: missionStatus,
      provider: "codex",
      attemptCount,
      reviewLevel: "cross",
      updatedAt: new Date().toISOString(),
      proofAvailable: true,
  };
  const detail = request.url === `/v2/missions/${missionId}`;
  response.end(JSON.stringify(detail ? {
    cockpitContractVersion: 2,
    generatedAt: new Date().toISOString(),
    consistency: "consistent",
    task,
    historyAvailable: true,
    historyMayBeTruncated: false,
    attempts: [
      { id: "223e4567-e89b-12d3-a456-426614174001", missionId, attemptNo: 1, provider: "codex", status: "failed", startedAt: "2026-12-03T03:00:00.000Z", finishedAt: "2026-12-03T03:01:00.000Z", fidelity: "observed" },
      { id: "223e4567-e89b-12d3-a456-426614174002", missionId, attemptNo: 2, provider: "claude", status: "succeeded", startedAt: "2026-12-03T03:02:00.000Z", finishedAt: "2026-12-03T03:03:00.000Z", fidelity: "observed" },
    ],
    events: [
      { id: "123e4567-e89b-12d3-a456-426614174001", missionId, kind: "task.interrupted", createdAt: "2026-12-03T03:01:10.000Z", attemptId: `${missionId}:1` },
      { id: "123e4567-e89b-12d3-a456-426614174002", missionId, kind: "task.requeued", createdAt: "2026-12-03T03:01:20.000Z", attemptId: `${missionId}:1` },
      { id: "123e4567-e89b-12d3-a456-426614174003", missionId, kind: "task.succeeded", createdAt: "2026-12-03T03:03:10.000Z", attemptId: `${missionId}:2` },
    ],
    recoveryEvidence: {
      status: "confirmed",
      interruptedAt: "2026-12-03T03:01:10.000Z",
      requeuedAt: "2026-12-03T03:01:20.000Z",
      interruptedAttemptNo: 1,
      resumedAttemptNo: 2,
      resumedAttemptStatus: "succeeded",
    },
    proof: {
      repositoryId: "c6-proof/synthetic",
      commitSha,
      href: `https://github.com/c6-proof/synthetic/commit/${commitSha}`,
    },
  } : {
    cockpitContractVersion: 2,
    generatedAt: new Date().toISOString(),
    tasks: [task],
    nextCursor: null,
  }));
});

server.listen(8791, "127.0.0.1", () => {
  process.stdout.write("synthetic runtime listening on http://127.0.0.1:8791\n");
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => {
    process.stdout.write(`synthetic runtime: ${authenticatedRequests} authenticated GET /v2/missions request(s)\n`);
    process.exit(0);
  }));
}
