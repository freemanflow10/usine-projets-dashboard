import type { ReactElement } from "react";
import { Activity, CheckCircle2, Clock3, ListTodo } from "lucide-react";
import type { ConnectionStatus } from "../../hooks/useFactoryState";
import type { FactoryMissionSummary, MissionStatus } from "../../types/factory";

interface MissionPanelProps {
  missions: FactoryMissionSummary[];
  connection: ConnectionStatus;
}

const STATUS_META: Record<MissionStatus, { label: string; style: string }> = {
  preparing: { label: "Préparation", style: "border-factory-cyan/25 bg-factory-cyan/10 text-factory-cyan" },
  queued: { label: "En file", style: "border-factory-warn/25 bg-factory-warn/10 text-factory-warn" },
  running: { label: "En cours", style: "border-factory-cyan/25 bg-factory-cyan/10 text-factory-cyan" },
  retrying: { label: "Nouvel essai", style: "border-factory-warn/25 bg-factory-warn/10 text-factory-warn" },
  succeeded: { label: "Terminée", style: "border-factory-ok/25 bg-factory-ok/10 text-factory-ok" },
  failed: { label: "Échec", style: "border-factory-bad/25 bg-factory-bad/10 text-factory-bad" },
  cancelled: { label: "Annulée", style: "border-white/10 bg-white/[0.035] text-factory-mut" },
};

function formatUpdatedAt(value: string): string {
  const date = Date.parse(value);
  if (!Number.isFinite(date)) return "Date inconnue";
  return new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function connectionLabel(connection: ConnectionStatus): string {
  if (connection === "live") return "Lecture en direct";
  if (connection === "offline") return "Runner indisponible";
  return "Maquette";
}

export default function MissionPanel({ missions, connection }: MissionPanelProps): ReactElement {
  const runningCount = missions.filter((mission) => mission.status === "running").length;
  const Icon = connection === "live" ? Activity : connection === "offline" ? Clock3 : ListTodo;

  return (
    <section aria-labelledby="missions-title" className="mt-6 rounded-2xl border border-factory-line/80 bg-factory-card/80 p-4 shadow-panel sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-factory-acc">Exécution</p>
          <h2 id="missions-title" className="mt-1 text-lg font-semibold text-white">Missions récentes</h2>
        </div>
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-medium ${connection === "live" ? "border-factory-ok/25 bg-factory-ok/10 text-factory-ok" : "border-white/10 bg-white/[0.035] text-factory-mut"}`}>
          <Icon aria-hidden="true" className="h-3.5 w-3.5" />
          {connectionLabel(connection)}
        </span>
      </div>

      <div className="mt-4 flex flex-wrap gap-2 text-xs text-factory-mut">
        <span className="rounded-lg border border-white/[0.07] bg-black/15 px-3 py-2">
          {missions.length} mission{missions.length === 1 ? "" : "s"} autorisée{missions.length === 1 ? "" : "s"}
        </span>
        <span className="rounded-lg border border-white/[0.07] bg-black/15 px-3 py-2">
          {runningCount} en cours
        </span>
      </div>

      {missions.length === 0 ? (
        <p className="mt-4 rounded-xl border border-dashed border-factory-line px-4 py-5 text-sm text-factory-mut">
          {connection === "live"
            ? "Aucune mission dans les projets autorisés."
            : connection === "offline"
              ? "La passerelle locale du runner ne répond pas."
              : "Connectez le serveur local pour afficher les missions du runner."}
        </p>
      ) : (
        <ul className="mt-4 grid gap-2 lg:grid-cols-2">
          {missions.map((mission) => {
            const status = STATUS_META[mission.status];
            return (
              <li key={mission.missionId} className="min-w-0 rounded-xl border border-white/[0.07] bg-black/15 p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-medium text-white" title={mission.title}>{mission.title}</h3>
                    <p className="mt-1 truncate text-[11px] text-factory-mut">
                      {mission.projectId} · {mission.provider} · {mission.role}
                    </p>
                  </div>
                  <span className={`shrink-0 rounded-full border px-2 py-1 text-[10px] font-medium ${status.style}`}>
                    {status.label}
                  </span>
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-2 text-[10px] text-factory-mut">
                  <span className="inline-flex items-center gap-1.5">
                    {mission.status === "succeeded" ? <CheckCircle2 aria-hidden="true" className="h-3 w-3 text-factory-ok" /> : null}
                    Tentative {mission.attemptCount} · revue {mission.reviewLevel}
                  </span>
                  <time dateTime={mission.updatedAt}>{formatUpdatedAt(mission.updatedAt)}</time>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
