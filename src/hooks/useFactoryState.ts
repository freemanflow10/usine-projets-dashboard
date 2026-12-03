// Accès à l'état de l'usine (§6) : mock par défaut, puis polling /api/factory-state.
// Si VITE_FACTORY_API_BASE est vide (hors-ligne, GitHub Pages), le dashboard
// reste en mode MAQUETTE ; sinon il poll le backend et bascule en LIVE / HORS LIGNE.
import { useCallback, useEffect, useRef, useState } from "react";
import type { FactoryMissionSummary, FactoryState, MissionStatus, Status, Station } from "../types/factory";
import { mockFactoryState } from "../data/mockFactoryState";

export type ConnectionStatus = "live" | "offline" | "mock";
export type MissionConnectionStatus = ConnectionStatus | "locked";

const API_BASE = (import.meta.env.VITE_FACTORY_API_BASE as string | undefined)?.trim() || "";
const FALLBACK_POLL_MS = 30_000;
const rawPoll = Number(import.meta.env.VITE_FACTORY_POLL_MS ?? FALLBACK_POLL_MS);
const POLL_MS = Number.isFinite(rawPoll) && rawPoll > 0 ? rawPoll : FALLBACK_POLL_MS;

export interface FactoryController {
  state: FactoryState;
  connection: ConnectionStatus;
  missions: FactoryMissionSummary[];
  missionConnection: MissionConnectionStatus;
  authenticateMissions: (password: string) => Promise<boolean>;
  logoutMissions: () => Promise<void>;
  approveDock: () => void;
  resetDemo: () => void;
}

const VALID_STATUS: readonly Status[] = ["ok", "warn", "bad", "idle"];
const VALID_MISSION_STATUS: readonly MissionStatus[] = [
  "preparing", "queued", "running", "retrying", "succeeded", "failed", "cancelled",
];

function parseMissions(payload: unknown): FactoryMissionSummary[] {
  if (typeof payload !== "object" || payload === null || !("missions" in payload) || !Array.isArray(payload.missions)) {
    throw new Error("Réponse de missions invalide");
  }
  return payload.missions.map((value: unknown) => {
    if (typeof value !== "object" || value === null) throw new Error("Mission invalide");
    const item = value as Record<string, unknown>;
    const reviewLevels = ["none", "light", "cross", "full"] as const;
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
      || !(reviewLevels as readonly string[]).includes(item.reviewLevel)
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
  });
}

// Garde les statuts reçus du serveur contre toute valeur inattendue.
function toStatus(value: unknown, fallback: Status = "idle"): Status {
  return typeof value === "string" && (VALID_STATUS as readonly string[]).includes(value)
    ? (value as Status)
    : fallback;
}

function normalize(input: FactoryState): FactoryState {
  return {
    ...input,
    stations: input.stations.map((st) => ({ ...st, status: toStatus(st.status) })),
    workshops: input.workshops.map((w) => ({ ...w, status: toStatus(w.status) })),
  };
}

function offlineCopy(source: FactoryState): FactoryState {
  return {
    ...structuredClone(source),
    isLive: false,
    updatedAt: new Date().toISOString(),
  };
}

export function useFactoryState(): FactoryController {
  const [state, setState] = useState<FactoryState>(mockFactoryState);
  const [connection, setConnection] = useState<ConnectionStatus>(
    API_BASE ? "offline" : "mock",
  );
  const [missions, setMissions] = useState<FactoryMissionSummary[]>([]);
  const [missionConnection, setMissionConnection] = useState<MissionConnectionStatus>(
    API_BASE ? "offline" : "mock",
  );
  const lastLive = useRef<FactoryState | null>(null);
  const lastMissions = useRef<FactoryMissionSummary[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const missionAbortRef = useRef<AbortController | null>(null);

  const poll = useCallback(async () => {
    if (!API_BASE) return;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const res = await fetch(`${API_BASE}/api/factory-state`, {
        headers: { Accept: "application/json" },
        signal: ac.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as FactoryState | null;
      if (!data) throw new Error("Réponse vide");
      const live = {
        ...normalize(data),
        isLive: true,
        updatedAt: new Date().toISOString(),
      };
      lastLive.current = live;
      setState(live);
      setConnection("live");
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      // Coupure du backend : badge HORS LIGNE, données tombées sur le mock.
      setConnection("offline");
      const last = lastLive.current;
      setState(last ? offlineCopy(last) : offlineCopy(mockFactoryState));
    }
  }, []);

  const pollMissions = useCallback(async (): Promise<boolean> => {
    if (!API_BASE) return false;
    missionAbortRef.current?.abort();
    const ac = new AbortController();
    missionAbortRef.current = ac;
    try {
      const response = await fetch(`${API_BASE}/api/missions?limit=8`, {
        headers: { Accept: "application/json" },
        credentials: "include",
        signal: ac.signal,
      });
      if (response.status === 401) {
        lastMissions.current = [];
        setMissions([]);
        setMissionConnection("locked");
        return false;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const current = parseMissions(await response.json());
      lastMissions.current = current;
      setMissions(current);
      setMissionConnection("live");
      return true;
    } catch (error) {
      if ((error as Error).name === "AbortError") return false;
      setMissionConnection("offline");
      setMissions(lastMissions.current);
      return false;
    }
  }, []);

  const authenticateMissions = useCallback(async (password: string): Promise<boolean> => {
    if (!API_BASE) return false;
    try {
      const response = await fetch(`${API_BASE}/api/missions/session`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        credentials: "include",
        body: JSON.stringify({ password }),
      });
      if (!response.ok) return false;
      return await pollMissions();
    } catch {
      setMissionConnection("offline");
      return false;
    }
  }, [pollMissions]);

  const logoutMissions = useCallback(async (): Promise<void> => {
    if (!API_BASE) return;
    try {
      await fetch(`${API_BASE}/api/missions/session/logout`, {
        method: "POST",
        credentials: "include",
      }).catch(() => undefined);
    } finally {
      lastMissions.current = [];
      setMissions([]);
      setMissionConnection("locked");
    }
  }, []);

  useEffect(() => {
    if (!API_BASE) return;
    const initialPoll = window.setTimeout(() => {
      void poll();
      void pollMissions();
    }, 0);
    const id = window.setInterval(() => {
      void poll();
      void pollMissions();
    }, POLL_MS);
    return () => {
      window.clearTimeout(initialPoll);
      window.clearInterval(id);
      abortRef.current?.abort();
      missionAbortRef.current?.abort();
    };
  }, [poll, pollMissions]);

  // « Feu vert » du quai : démonstration locale, validée par l'origine côté serveur.
  const approveDock = useCallback(() => {
    setState((s) => ({
      ...s,
      updatedAt: new Date().toISOString(),
      stations: s.stations.map((st: Station): Station =>
        st.id === "quai"
          ? {
              ...st,
              status: "ok",
              summary: "Feu vert : le lot 3x-A part en production.",
              pendingBoxes: 0,
            }
          : st,
      ),
    }));
    if (!API_BASE) return;
    void (async () => {
      try {
        const res = await fetch(`${API_BASE}/api/dock/approve`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ stationId: "quai" }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        void poll(); // resynchronise immédiatement avec le serveur
      } catch {
        // Le feu vert local est conservé ; le prochain polling resynchronisera.
      }
    })();
  }, [poll]);

  // Remet l'ensemble à l'état initial (démonstration), puis re-sonde si connecté.
  const resetDemo = useCallback(() => {
    setState(() => structuredClone(mockFactoryState));
    if (API_BASE) {
      lastLive.current = null;
      setConnection("offline");
      void poll();
    } else {
      setConnection("mock");
    }
  }, [poll]);

  return {
    state,
    connection,
    missions,
    missionConnection,
    authenticateMissions,
    logoutMissions,
    approveDock,
    resetDemo,
  };
}
