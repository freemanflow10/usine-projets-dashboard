// Accès à l'état de l'usine (§6) : mock par défaut, puis polling /api/factory-state.
// Si VITE_FACTORY_API_BASE est vide (hors-ligne, GitHub Pages), le dashboard
// reste en mode MAQUETTE ; sinon il poll le backend et bascule en LIVE / HORS LIGNE.
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { FactoryMissionDetail, FactoryMissionSummary, FactoryState, Status, Station } from "../types/factory";
import { mockFactoryState } from "../data/mockFactoryState";
import {
  initialMissionCatalogState,
  parseMissionDetail,
  parseMissionCatalog,
  reduceMissionCatalogState,
  reduceMissionDetailState,
} from "./missionCatalogState";
import type { MissionConnectionStatus, MissionDetailState } from "./missionCatalogState";

export type ConnectionStatus = "live" | "offline" | "mock";
export type { MissionConnectionStatus } from "./missionCatalogState";

const API_BASE = (import.meta.env.VITE_FACTORY_API_BASE as string | undefined)?.trim() || "";
const FALLBACK_POLL_MS = 30_000;
const rawPoll = Number(import.meta.env.VITE_FACTORY_POLL_MS ?? FALLBACK_POLL_MS);
const POLL_MS = Number.isFinite(rawPoll) && rawPoll > 0 ? rawPoll : FALLBACK_POLL_MS;

export interface FactoryController {
  state: FactoryState;
  connection: ConnectionStatus;
  missions: FactoryMissionSummary[];
  missionConnection: MissionConnectionStatus;
  catalogGeneratedAt: string | null;
  missionDetails: Record<string, MissionDetailState>;
  authenticateMissions: (password: string) => Promise<boolean>;
  loadMissionDetail: (missionId: string) => Promise<void>;
  logoutMissions: () => Promise<void>;
  approveDock: () => void;
  resetDemo: () => void;
}

const VALID_STATUS: readonly Status[] = ["ok", "warn", "bad", "idle"];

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
  const [missionCatalog, dispatchMissionCatalog] = useReducer(
    reduceMissionCatalogState,
    initialMissionCatalogState(API_BASE ? "offline" : "mock"),
  );
  const [missionDetails, setMissionDetails] = useState<Record<string, MissionDetailState>>({});
  const lastLive = useRef<FactoryState | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const missionAbortRef = useRef<AbortController | null>(null);
  const detailAbortRef = useRef(new Map<string, AbortController>());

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
    const timeoutMs = Math.min(10_000, Math.max(250, POLL_MS * 0.8));
    const timeout = window.setTimeout(() => {
      ac.abort(new DOMException("La lecture du catalogue a expiré.", "TimeoutError"));
    }, timeoutMs);
    try {
      const response = await fetch(`${API_BASE}/api/missions/v2?limit=8`, {
        headers: { Accept: "application/json" },
        credentials: "include",
        signal: ac.signal,
      });
      if (response.status === 401) {
        dispatchMissionCatalog({ type: "locked" });
        setMissionDetails(reduceMissionDetailState({}, { type: "locked" }));
        return false;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const snapshot = parseMissionCatalog(await response.json());
      dispatchMissionCatalog({ type: "received", snapshot });
      return true;
    } catch (error) {
      if ((error as Error).name === "AbortError" && ac.signal.reason?.name !== "TimeoutError") return false;
      dispatchMissionCatalog({ type: "sourceUnavailable" });
      return false;
    } finally {
      window.clearTimeout(timeout);
    }
  }, []);

  const loadMissionDetail = useCallback(async (missionId: string): Promise<void> => {
    if (!API_BASE) return;
    detailAbortRef.current.get(missionId)?.abort();
    const controller = new AbortController();
    detailAbortRef.current.set(missionId, controller);
    setMissionDetails((current) => reduceMissionDetailState(current, { type: "loading", missionId }));
    try {
      const response = await fetch(`${API_BASE}/api/missions/v2/${encodeURIComponent(missionId)}`, {
        headers: { Accept: "application/json" },
        credentials: "include",
        signal: controller.signal,
      });
      if (response.status === 401) {
        dispatchMissionCatalog({ type: "locked" });
        setMissionDetails(reduceMissionDetailState({}, { type: "locked" }));
        return;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const detail: FactoryMissionDetail = parseMissionDetail(await response.json(), missionId);
      setMissionDetails((current) => reduceMissionDetailState(current, { type: "ready", missionId, detail }));
    } catch (error) {
      if ((error as Error).name === "AbortError") return;
      setMissionDetails((current) => reduceMissionDetailState(current, { type: "failed", missionId }));
    } finally {
      if (detailAbortRef.current.get(missionId) === controller) detailAbortRef.current.delete(missionId);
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
      dispatchMissionCatalog({ type: "sourceUnavailable" });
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
      // Annule aussi le poll catalogue en vol : une réponse 200 déjà autorisée
      // ne doit pas ressusciter la liste après « Verrouiller ».
      missionAbortRef.current?.abort();
      missionAbortRef.current = null;
      dispatchMissionCatalog({ type: "locked" });
      for (const controller of detailAbortRef.current.values()) controller.abort();
      detailAbortRef.current.clear();
      setMissionDetails(reduceMissionDetailState({}, { type: "locked" }));
    }
  }, []);

  useEffect(() => {
    if (!API_BASE) return;
    const detailControllers = detailAbortRef.current;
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
      for (const controller of detailControllers.values()) controller.abort();
      detailControllers.clear();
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
    missions: missionCatalog.missions,
    missionConnection: missionCatalog.connection,
    catalogGeneratedAt: missionCatalog.generatedAt,
    missionDetails,
    authenticateMissions,
    loadMissionDetail,
    logoutMissions,
    approveDock,
    resetDemo,
  };
}
