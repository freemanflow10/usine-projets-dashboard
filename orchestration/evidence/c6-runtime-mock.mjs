import { createServer } from "node:http";

const token = process.env.C6_PROOF_RUNTIME_TOKEN;
let authenticatedRequests = 0;
let available = true;
let missionStatus = "retrying";
let attemptCount = 2;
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
        if (state.status === "retrying" || state.status === "running") missionStatus = state.status;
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

  if (request.method !== "GET" || !request.url?.startsWith("/v1/missions")) {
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
  response.end(JSON.stringify({
    cockpitContractVersion: 1,
    tasks: [{
      missionId: "123e4567-e89b-12d3-a456-426614174000",
      projectId: "c6-proof",
      title: "Synthetic browser proof mission",
      role: "execute",
      status: missionStatus,
      provider: "codex",
      attemptCount,
      reviewLevel: "cross",
      updatedAt: new Date().toISOString(),
    }],
  }));
});

server.listen(8791, "127.0.0.1", () => {
  process.stdout.write("synthetic runtime listening on http://127.0.0.1:8791\n");
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => {
    process.stdout.write(`synthetic runtime: ${authenticatedRequests} authenticated GET /v1/missions request(s)\n`);
    process.exit(0);
  }));
}
