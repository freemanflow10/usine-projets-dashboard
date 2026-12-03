import assert from "node:assert/strict";
import { test } from "node:test";
import {
  initialMissionCatalogState,
  parseMissionCatalog,
  reduceMissionCatalogState,
} from "../src/hooks/missionCatalogState.ts";

const mission = {
  missionId: "123e4567-e89b-12d3-a456-426614174000",
  projectId: "c6-proof",
  title: "Synthetic retry mission",
  role: "execute",
  status: "retrying",
  provider: "codex",
  attemptCount: 2,
  reviewLevel: "cross",
  updatedAt: "2026-12-03T03:00:00.000Z",
};
const generatedAt = "2026-12-03T03:01:00.000Z";

test("keeps the last good catalogue and timestamp while marking its source unavailable", () => {
  const snapshot = parseMissionCatalog({ generatedAt, missions: [mission] });
  const live = reduceMissionCatalogState(initialMissionCatalogState("offline"), { type: "received", snapshot });
  const stale = reduceMissionCatalogState(live, { type: "sourceUnavailable" });

  assert.equal(live.connection, "live");
  assert.equal(live.generatedAt, generatedAt);
  assert.equal(stale.connection, "offline");
  assert.equal(stale.generatedAt, generatedAt);
  assert.deepEqual(stale.missions, [mission]);
});

test("replaces a stale catalogue on recovery and clears it when access is locked", () => {
  const retrying = parseMissionCatalog({ generatedAt, missions: [mission] });
  const live = reduceMissionCatalogState(initialMissionCatalogState("offline"), { type: "received", snapshot: retrying });
  const newGeneratedAt = "2026-12-03T03:02:00.000Z";
  const recovered = reduceMissionCatalogState(live, {
    type: "received",
    snapshot: { generatedAt: newGeneratedAt, missions: [{ ...mission, status: "running", attemptCount: 3 }] },
  });
  const locked = reduceMissionCatalogState(recovered, { type: "locked" });

  assert.equal(live.missions[0]?.status, "retrying");
  assert.equal(recovered.missions[0]?.status, "running");
  assert.equal(recovered.missions[0]?.attemptCount, 3);
  assert.equal(recovered.generatedAt, newGeneratedAt);
  assert.equal(locked.connection, "locked");
  assert.equal(locked.generatedAt, null);
  assert.deepEqual(locked.missions, []);
});

test("rejects catalogues without a valid generatedAt timestamp", () => {
  assert.throws(() => parseMissionCatalog({ generatedAt: "bad-date", missions: [] }), /catalogue invalide/);
});
