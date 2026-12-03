import type { FactoryMissionSummary, MissionStatus } from "../types/factory";

export type MissionConnectionStatus = "live" | "offline" | "mock" | "locked";

export interface MissionCatalogSnapshot {
  generatedAt: string;
  missions: FactoryMissionSummary[];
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
const REVIEW_LEVELS = ["none", "light", "cross", "full"] as const;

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
  if (!isRecord(payload) || typeof payload.generatedAt !== "string" || !Number.isFinite(Date.parse(payload.generatedAt))) {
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
    || typeof item.provider !== "string"
    || !Number.isSafeInteger(item.attemptCount)
    || (item.attemptCount as number) < 0
    || typeof item.reviewLevel !== "string"
    || !(REVIEW_LEVELS as readonly string[]).includes(item.reviewLevel)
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
    provider: item.provider,
    attemptCount: item.attemptCount as number,
    reviewLevel: item.reviewLevel as FactoryMissionSummary["reviewLevel"],
    updatedAt: item.updatedAt,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
