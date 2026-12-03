import assert from "node:assert/strict";
import { test } from "node:test";
import {
  initialMissionCatalogState,
  parseMissionCatalog,
  parseMissionDetail,
  reduceMissionCatalogState,
  reduceMissionDetailState,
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
    { id: "123e4567-e89b-12d3-a456-426614174001", missionId: mission.missionId, kind: "task.interrupted", createdAt: generatedAt, attemptId: `${mission.missionId}:1` },
    { id: "123e4567-e89b-12d3-a456-426614174002", missionId: mission.missionId, kind: "task.requeued", createdAt: generatedAt, attemptId: `${mission.missionId}:1` },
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
  const live = reduceMissionCatalogState(initialMissionCatalogState("offline"), { type: "received", snapshot });
  const stale = reduceMissionCatalogState(live, { type: "sourceUnavailable" });

  assert.equal(live.connection, "live");
  assert.equal(live.generatedAt, generatedAt);
  assert.equal(stale.connection, "offline");
  assert.equal(stale.generatedAt, generatedAt);
  assert.deepEqual(stale.missions, [mission]);
});

test("replaces a stale catalogue on recovery and clears it when access is locked", () => {
  const retrying = parseMissionCatalog({ cockpitContractVersion: 2, generatedAt, missions: [mission] });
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

test("accepts the review levels emitted by the runtime, including opus and null", () => {
  const snapshot = parseMissionCatalog({
    cockpitContractVersion: 2,
    generatedAt,
    missions: [
      { ...mission, reviewLevel: "opus" },
      { ...mission, reviewLevel: null },
      { ...mission, reviewLevel: "none" },
    ],
  });
  assert.deepEqual(snapshot.missions.map(({ reviewLevel }) => reviewLevel), ["opus", null, "none"]);
});

test("isolates an unknown review level on its own mission instead of dropping the catalogue", () => {
  const snapshot = parseMissionCatalog({
    cockpitContractVersion: 2,
    generatedAt,
    missions: [
      { ...mission, reviewLevel: "future-level" },
      { ...mission, missionId: "123e4567-e89b-12d3-a456-426614174001", reviewLevel: "cross" },
    ],
  });
  assert.equal(snapshot.missions.length, 2);
  assert.equal(snapshot.missions[0]?.reviewLevel, null);
  assert.equal(snapshot.missions[1]?.reviewLevel, "cross");
  const live = reduceMissionCatalogState(initialMissionCatalogState("offline"), { type: "received", snapshot });
  assert.equal(live.connection, "live");
  assert.equal(live.missions.length, 2, "le catalogue ne doit pas être remplacé par un écran d'accès refusé");
});

test("parses a detail whose task is under opus review", () => {
  const parsed = parseMissionDetail({ ...missionDetail, task: { ...missionDetail.task, reviewLevel: "opus" } }, mission.missionId);
  assert.equal(parsed.proof?.href, missionDetail.proof.href);
  const unknownLevel = parseMissionDetail({ ...missionDetail, task: { ...missionDetail.task, reviewLevel: "future-level" } }, mission.missionId);
  assert.equal(unknownLevel.proof?.href, missionDetail.proof.href);
});

test("keeps the last loaded detail through a transient error and clears it when locked", () => {
  const detail = parseMissionDetail(missionDetail, mission.missionId);
  const key = mission.missionId;
  let state = reduceMissionDetailState({}, { type: "ready", missionId: key, detail });
  state = reduceMissionDetailState(state, { type: "loading", missionId: key });
  assert.equal(state[key]?.status, "loading");
  assert.equal(state[key]?.detail, detail);
  state = reduceMissionDetailState(state, { type: "failed", missionId: key });
  assert.equal(state[key]?.status, "error");
  assert.equal(state[key]?.detail?.proof?.href, missionDetail.proof.href);
  assert.deepEqual(reduceMissionDetailState(state, { type: "locked" }), {});

  const neverLoaded = reduceMissionDetailState({}, { type: "failed", missionId: key });
  assert.equal(neverLoaded[key]?.status, "error");
  assert.equal(neverLoaded[key]?.detail, undefined);
});

test("rejects wrong mission ids and arbitrary proof destinations", () => {
  assert.throws(() => parseMissionDetail(missionDetail, "00000000-0000-0000-0000-000000000000"), /Mission inattendue/);
  assert.throws(() => parseMissionDetail({
    ...missionDetail,
    proof: { ...missionDetail.proof, href: "https://attacker.example/" },
  }, mission.missionId), /Destination de preuve non canonique/);
});
