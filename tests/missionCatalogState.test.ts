import assert from "node:assert/strict";
import { test } from "node:test";
import {
  initialMissionCatalogState,
  parseMissionCatalog,
  parseMissionDetail,
  reconcileMissionDetails,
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
  proofAvailable: false,
};
const generatedAt = "2026-12-03T03:01:00.000Z";

const missionDetail = {
  cockpitContractVersion: 2,
  generatedAt,
  consistency: "consistent",
  task: { ...mission, status: "succeeded", proofAvailable: true },
  historyAvailable: true,
  historyMayBeTruncated: false,
  attempts: [
    { id: "223e4567-e89b-12d3-a456-426614174001", missionId: mission.missionId, attemptNo: 1, provider: "codex", status: "failed", startedAt: generatedAt, finishedAt: generatedAt, fidelity: "observed" },
    { id: "223e4567-e89b-12d3-a456-426614174002", missionId: mission.missionId, attemptNo: 2, provider: "claude", status: "succeeded", startedAt: generatedAt, finishedAt: generatedAt, fidelity: "observed" },
  ],
  events: [
    { id: "123e4567-e89b-12d3-a456-426614174001", missionId: mission.missionId, kind: "task.interrupted", createdAt: generatedAt, attemptNo: 1 },
    { id: "123e4567-e89b-12d3-a456-426614174002", missionId: mission.missionId, kind: "task.requeued", createdAt: generatedAt, attemptNo: 1 },
  ],
  recoveryEvidence: {
    status: "confirmed", interruptedAt: generatedAt, requeuedAt: generatedAt,
    interruptedAttemptNo: 1, resumedAttemptNo: 2, resumedAttemptStatus: "succeeded",
  },
  proof: {
    repositoryId: "c6-proof/synthetic",
    commitSha: "a".repeat(40),
    href: `https://github.com/c6-proof/synthetic/commit/${"a".repeat(40)}`,
  },
};

test("keeps the last good catalogue and timestamp while marking its source unavailable", () => {
  const snapshot = parseMissionCatalog({ cockpitContractVersion: 2, generatedAt, missions: [mission] });
  const initial = initialMissionCatalogState("offline");
  const live = reduceMissionCatalogState(initial, { type: "received", epoch: initial.epoch, snapshot });
  const stale = reduceMissionCatalogState(live, { type: "sourceUnavailable", epoch: live.epoch });

  assert.equal(live.connection, "live");
  assert.equal(live.generatedAt, generatedAt);
  assert.equal(stale.connection, "offline");
  assert.equal(stale.generatedAt, generatedAt);
  assert.deepEqual(stale.missions, [mission]);
});

test("replaces a stale catalogue on recovery and clears it when access is locked", () => {
  const retrying = parseMissionCatalog({ cockpitContractVersion: 2, generatedAt, missions: [mission] });
  const initial = initialMissionCatalogState("offline");
  const live = reduceMissionCatalogState(initial, { type: "received", epoch: initial.epoch, snapshot: retrying });
  const newGeneratedAt = "2026-12-03T03:02:00.000Z";
  const recovered = reduceMissionCatalogState(live, {
    type: "received",
    epoch: live.epoch,
    snapshot: { generatedAt: newGeneratedAt, missions: [{ ...mission, status: "running", attemptCount: 3 }] },
  });
  const locked = reduceMissionCatalogState(recovered, { type: "locked", epoch: recovered.epoch + 1 });

  assert.equal(live.missions[0]?.status, "retrying");
  assert.equal(recovered.missions[0]?.status, "running");
  assert.equal(recovered.missions[0]?.attemptCount, 3);
  assert.equal(recovered.generatedAt, newGeneratedAt);
  assert.equal(locked.connection, "locked");
  assert.equal(locked.generatedAt, null);
  assert.deepEqual(locked.missions, []);
});

test("rejects catalogues without a valid generatedAt timestamp", () => {
  assert.throws(() => parseMissionCatalog({ cockpitContractVersion: 2, generatedAt: "bad-date", missions: [] }), /catalogue invalide/);
});

test("parses the versioned interruption, retry and canonical proof projection", () => {
  const parsed = parseMissionDetail(missionDetail, mission.missionId);
  assert.equal(parsed.recoveryEvidence.status, "confirmed");
  assert.deepEqual(parsed.events.map(({ kind, attemptNo }) => [kind, attemptNo]), [
    ["task.interrupted", 1], ["task.requeued", 1],
  ]);
  assert.equal(parsed.attempts.length, 2);
  assert.equal(parsed.proof?.href, missionDetail.proof.href);
});

test("marks open details stale when the latest summary changes", () => {
  const detail = parseMissionDetail(missionDetail, mission.missionId);
  const latestDetailSummary = parseMissionCatalog({
    cockpitContractVersion: 2,
    generatedAt,
    missions: [missionDetail.task],
  }).missions[0];
  assert.ok(latestDetailSummary);
  const details = { [mission.missionId]: { status: "ready" as const, detail } };
  const changedSummary = { ...latestDetailSummary, status: "running" as const, attemptCount: 3 };

  const stale = reconcileMissionDetails(details, [changedSummary]);
  assert.equal(stale[mission.missionId]?.stale, true);
  assert.equal(stale[mission.missionId]?.detail?.mission.status, "succeeded");

  const refreshed = reconcileMissionDetails(stale, [latestDetailSummary]);
  assert.equal(refreshed[mission.missionId]?.stale, false);
});

test("ignores a catalogue response that arrives after local access is locked", () => {
  const initial = initialMissionCatalogState("live");
  const locked = reduceMissionCatalogState(initial, { type: "locked", epoch: initial.epoch + 1 });
  const lateResponse = reduceMissionCatalogState(locked, {
    type: "received",
    epoch: initial.epoch,
    snapshot: { generatedAt, missions: [mission] },
  });
  const lateFailure = reduceMissionCatalogState(lateResponse, { type: "sourceUnavailable", epoch: initial.epoch });

  assert.equal(lateFailure.connection, "locked");
  assert.deepEqual(lateFailure.missions, []);
  assert.equal(lateFailure.generatedAt, null);
});

test("rejects wrong mission ids and arbitrary proof destinations", () => {
  assert.throws(() => parseMissionDetail(missionDetail, "00000000-0000-0000-0000-000000000000"), /Mission inattendue/);
  assert.throws(() => parseMissionDetail({
    ...missionDetail,
    proof: { ...missionDetail.proof, href: "https://attacker.example/" },
  }, mission.missionId), /Destination de preuve non canonique/);
});
