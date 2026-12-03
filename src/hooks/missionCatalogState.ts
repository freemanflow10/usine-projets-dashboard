import type {
  FactoryMissionAttempt,
  FactoryMissionDetail,
  FactoryMissionEvent,
  FactoryMissionProof,
  FactoryMissionRecoveryEvidence,
  FactoryMissionSummary,
  MissionReviewLevel,
  MissionStatus,
} from "../types/factory";

export type MissionConnectionStatus = "live" | "offline" | "mock" | "locked";

export interface MissionCatalogSnapshot {
  generatedAt: string;
  missions: FactoryMissionSummary[];
}

export interface MissionDetailState {
  status: "loading" | "error" | "ready";
  detail?: FactoryMissionDetail;
}

/**
 * Garde déjà chargé sur erreur transitoire le dernier détail affiché
 * (même politique que le catalogue : dernier bon instantané conservé et
 * marqué périmé). Sur `locked`, le détail est effacé.
 */
export function reduceMissionDetailState(
  current: Record<string, MissionDetailState>,
  action:
    | { type: "loading"; missionId: string; detail?: FactoryMissionDetail }
    | { type: "ready"; missionId: string; detail: FactoryMissionDetail }
    | { type: "failed"; missionId: string }
    | { type: "locked" },
): Record<string, MissionDetailState> {
  switch (action.type) {
    case "loading":
      return { ...current, [action.missionId]: { status: "loading", detail: current[action.missionId]?.detail } };
    case "ready":
      return { ...current, [action.missionId]: { status: "ready", detail: action.detail } };
    case "failed": {
      const previous = current[action.missionId]?.detail;
      return { ...current, [action.missionId]: previous ? { status: "error", detail: previous } : { status: "error" } };
    }
    case "locked":
      return {};
  }
}

export interface MissionCatalogState {
  missions: FactoryMissionSummary[];
  connection: MissionConnectionStatus;
  generatedAt: string | null;
}

export type MissionCatalogAction =
  | { type: "received"; snapshot: MissionCatalogSnapshot }
  | { type: "sourceUnavailable" }
  | { type: "locked" };

const VALID_MISSION_STATUS: readonly MissionStatus[] = [
  "preparing", "queued", "running", "retrying", "succeeded", "failed", "cancelled",
];
/** Valeurs réellement émises par le runtime (`ReviewLevel`). */
const REVIEW_LEVELS: readonly MissionReviewLevel[] = ["none", "cross", "opus"];

/**
 * Une valeur hors contrat est marquée `null` sur la seule mission concernée
 * (`null` est aussi autorisé par le contrat v2) : elle ne fait jamais tomber
 * toute la liste. Un type inattendu, lui, reste un rejet.
 */
function parseReviewLevel(value: unknown): MissionReviewLevel {
  if (value === null) return null;
  if (typeof value !== "string") throw new Error("Mission invalide");
  return (REVIEW_LEVELS as readonly string[]).includes(value) ? (value as MissionReviewLevel) : null;
}

export function initialMissionCatalogState(connection: MissionConnectionStatus): MissionCatalogState {
  return { missions: [], connection, generatedAt: null };
}

export function reduceMissionCatalogState(
  state: MissionCatalogState,
  action: MissionCatalogAction,
): MissionCatalogState {
  switch (action.type) {
    case "received":
      return {
        missions: action.snapshot.missions,
        connection: "live",
        generatedAt: action.snapshot.generatedAt,
      };
    case "sourceUnavailable":
      return { ...state, connection: "offline" };
    case "locked":
      return initialMissionCatalogState("locked");
  }
}

export function parseMissionCatalog(payload: unknown): MissionCatalogSnapshot {
  if (
    !isRecord(payload)
    || payload.cockpitContractVersion !== 2
    || typeof payload.generatedAt !== "string"
    || !Number.isFinite(Date.parse(payload.generatedAt))
  ) {
    throw new Error("Réponse de catalogue invalide");
  }
  if (!Array.isArray(payload.missions)) throw new Error("Réponse de missions invalide");
  return { generatedAt: payload.generatedAt, missions: payload.missions.map(parseMission) };
}

function parseMission(value: unknown): FactoryMissionSummary {
  if (!isRecord(value)) throw new Error("Mission invalide");
  const item = value;
  if (
    typeof item.missionId !== "string"
    || typeof item.projectId !== "string"
    || typeof item.title !== "string"
    || (item.role !== "plan" && item.role !== "execute" && item.role !== "review")
    || typeof item.status !== "string"
    || !(VALID_MISSION_STATUS as readonly string[]).includes(item.status)
    || (item.provider !== null && typeof item.provider !== "string")
    || !Number.isSafeInteger(item.attemptCount)
    || (item.attemptCount as number) < 0
    || typeof item.proofAvailable !== "boolean"
    || typeof item.updatedAt !== "string"
    || !Number.isFinite(Date.parse(item.updatedAt))
  ) {
    throw new Error("Mission invalide");
  }
  return {
    missionId: item.missionId,
    projectId: item.projectId,
    title: item.title,
    role: item.role,
    status: item.status as MissionStatus,
    provider: item.provider as string | null,
    attemptCount: item.attemptCount as number,
    reviewLevel: parseReviewLevel(item.reviewLevel),
    updatedAt: item.updatedAt,
    proofAvailable: item.proofAvailable,
  };
}

export function parseMissionDetail(payload: unknown, expectedMissionId: string): FactoryMissionDetail {
  if (
    !isRecord(payload)
    || payload.cockpitContractVersion !== 2
    || (payload.consistency !== "consistent" && payload.consistency !== "refreshing")
    || typeof payload.historyAvailable !== "boolean"
    || typeof payload.historyMayBeTruncated !== "boolean"
    || !Array.isArray(payload.attempts)
    || payload.attempts.length > 100
    || !Array.isArray(payload.events)
    || payload.events.length > 100
  ) throw new Error("Détail de mission invalide");

  const mission = parseMission(payload.task);
  if (mission.missionId !== expectedMissionId) throw new Error("Mission inattendue");
  const attempts = payload.attempts.map((value) => parseAttempt(value, expectedMissionId));
  const events = payload.events.map((value, index) => parseEvent(value, expectedMissionId, index));
  const recoveryEvidence = parseRecoveryEvidence(payload.recoveryEvidence);
  const proof = parseProof(payload.proof);
  if ((proof !== null) !== mission.proofAvailable) throw new Error("Référence de preuve incohérente");
  return {
    mission,
    consistency: payload.consistency,
    historyAvailable: payload.historyAvailable,
    historyMayBeTruncated: payload.historyMayBeTruncated,
    attempts,
    events,
    recoveryEvidence,
    proof,
  };
}

function parseAttempt(value: unknown, missionId: string): FactoryMissionAttempt {
  if (!isRecord(value)
    || value.missionId !== missionId
    || !Number.isSafeInteger(value.attemptNo)
    || (value.attemptNo as number) < 1
    || !["running", "succeeded", "failed", "cancelled"].includes(String(value.status))
    || (value.provider !== null && (typeof value.provider !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(value.provider)))
    || !optionalIsoDate(value.startedAt)
    || !optionalIsoDate(value.finishedAt)) {
    throw new Error("Tentative de mission invalide");
  }
  return {
    attemptNo: value.attemptNo as number,
    provider: value.provider as string | null,
    status: value.status as FactoryMissionAttempt["status"],
    startedAt: value.startedAt as string | null,
    finishedAt: value.finishedAt as string | null,
  };
}

function parseEvent(value: unknown, missionId: string, index: number): FactoryMissionEvent {
  if (!isRecord(value)
    || value.missionId !== missionId
    || typeof value.kind !== "string"
    || !/^task\.[a-z.]+$/.test(value.kind)
    || typeof value.createdAt !== "string"
    || !Number.isFinite(Date.parse(value.createdAt))) {
    throw new Error("Événement de mission invalide");
  }
  const attemptNo = value.attemptId === null ? null : parseAttemptNumber(value.attemptId, missionId);
  if (value.attemptId !== null && attemptNo === null) throw new Error("Tentative événement invalide");
  return { id: `event-${index}`, kind: value.kind, createdAt: value.createdAt, attemptNo };
}

function parseRecoveryEvidence(value: unknown): FactoryMissionRecoveryEvidence {
  if (!isRecord(value)
    || !["confirmed", "requeued", "unknown"].includes(String(value.status))
    || !optionalIsoDate(value.interruptedAt)
    || !optionalIsoDate(value.requeuedAt)
    || !nullablePositiveInt(value.interruptedAttemptNo)
    || !nullablePositiveInt(value.resumedAttemptNo)
    || !(value.resumedAttemptStatus === null
      || ["running", "succeeded", "failed", "cancelled"].includes(String(value.resumedAttemptStatus)))) {
    throw new Error("Preuve de reprise invalide");
  }
  const reason = value.reason;
  if (reason !== undefined && !["history_unavailable", "history_truncated", "not_observed"].includes(String(reason))) {
    throw new Error("Cause de reprise inconnue");
  }
  return {
    status: value.status as FactoryMissionRecoveryEvidence["status"],
    interruptedAt: value.interruptedAt as string | null,
    requeuedAt: value.requeuedAt as string | null,
    interruptedAttemptNo: value.interruptedAttemptNo as number | null,
    resumedAttemptNo: value.resumedAttemptNo as number | null,
    resumedAttemptStatus: value.resumedAttemptStatus as FactoryMissionRecoveryEvidence["resumedAttemptStatus"],
    ...(reason === undefined ? {} : { reason: reason as NonNullable<FactoryMissionRecoveryEvidence["reason"]> }),
  };
}

function parseProof(value: unknown): FactoryMissionProof | null {
  if (value === null) return null;
  if (!isRecord(value)
    || typeof value.repositoryId !== "string"
    || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value.repositoryId)
    || typeof value.commitSha !== "string"
    || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(value.commitSha)
    || typeof value.href !== "string") throw new Error("Référence de preuve invalide");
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
  ) throw new Error("Destination de preuve non canonique");
  return { repositoryId: value.repositoryId, commitSha: value.commitSha, href: url.href };
}

function parseAttemptNumber(value: unknown, missionId: string): number | null {
  if (typeof value !== "string") return null;
  const match = value.match(/^([0-9a-f-]{36}):([1-9]\d{0,4})$/i);
  if (match?.[1]?.toLowerCase() !== missionId.toLowerCase()) return null;
  return Number(match[2]);
}

function optionalIsoDate(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && Number.isFinite(Date.parse(value)));
}

function nullablePositiveInt(value: unknown): value is number | null {
  return value === null || (Number.isSafeInteger(value) && (value as number) >= 1);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
