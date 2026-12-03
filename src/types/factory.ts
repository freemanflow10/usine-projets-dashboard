// Source de vérité unique entre composants 3D et HUD (§4 du cahier des charges)

export type Status = "ok" | "warn" | "bad" | "idle";

export interface KpiItem {
  label: string;
  value: string;
}

export type WorkshopId =
  | "idees"
  | "recrutmatch"
  | "architecture"
  | "communication";

export interface Workshop {
  id: WorkshopId;
  title: string;
  status: Status;
  statusText: string;
  progress: number; // 0 à 100
  progressLabel: string;
  worker: string;
  quota: string;
  nextAction: string;
  note: string;
  kpis: KpiItem[];
}

export type StationId =
  | "chef"
  | "codex"
  | "gemini"
  | "deepseek"
  | "qc"
  | "banc"
  | "serveurs"
  | "quai";

export interface Station {
  id: StationId;
  label: string;
  kind: "booth" | "robot" | "machine" | "dock";
  status: Status;
  position: [number, number, number];
  color?: string;
  summary: string;
  metrics: KpiItem[];
  pendingBoxes: number; // Empile des cartons devant le poste si > 0
  canApprove?: boolean; // Affiche le bouton "Feu vert" dans le drawer
}

export interface ConveyorFlow {
  id: string;
  points: [number, number, number][];
  activeBoxes: number;
  speed: number; // Unités par seconde (0 = arrêté)
}

export interface FactoryState {
  updatedAt: string;
  isLive: boolean;
  globalKpis: {
    workshopsCount: number;
    ideasTotal: number;
    ideasToSort: number;
  };
  workshops: Workshop[];
  stations: Station[];
  flows: ConveyorFlow[];
}

export type MissionStatus =
  | "preparing"
  | "queued"
  | "running"
  | "retrying"
  | "succeeded"
  | "failed"
  | "cancelled";

/** Niveaux réellement émis par le runtime (`ReviewLevel`) ; `null` autorisé par le contrat v2 avant finalisation. */
export type MissionReviewLevel = "none" | "cross" | "opus" | null;

export interface FactoryMissionSummary {
  missionId: string;
  projectId: string;
  title: string;
  role: "plan" | "execute" | "review";
  status: MissionStatus;
  provider: string | null;
  attemptCount: number;
  reviewLevel: MissionReviewLevel;
  updatedAt: string;
  proofAvailable: boolean;
}

export interface FactoryMissionAttempt {
  attemptNo: number;
  provider: string | null;
  status: "running" | "succeeded" | "failed" | "cancelled";
  startedAt: string | null;
  finishedAt: string | null;
}

export interface FactoryMissionEvent {
  id: string;
  kind: string;
  createdAt: string;
  attemptNo: number | null;
}

export interface FactoryMissionRecoveryEvidence {
  status: "confirmed" | "requeued" | "unknown";
  interruptedAt: string | null;
  requeuedAt: string | null;
  interruptedAttemptNo: number | null;
  resumedAttemptNo: number | null;
  resumedAttemptStatus: "running" | "succeeded" | "failed" | "cancelled" | null;
  reason?: "history_unavailable" | "history_truncated" | "not_observed";
}

export interface FactoryMissionProof {
  repositoryId: string;
  commitSha: string;
  href: string;
}

export interface FactoryMissionDetail {
  mission: FactoryMissionSummary;
  consistency: "consistent" | "refreshing";
  historyAvailable: boolean;
  historyMayBeTruncated: boolean;
  attempts: FactoryMissionAttempt[];
  events: FactoryMissionEvent[];
  recoveryEvidence: FactoryMissionRecoveryEvidence;
  proof: FactoryMissionProof | null;
}
