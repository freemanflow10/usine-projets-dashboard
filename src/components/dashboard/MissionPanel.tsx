import { useState } from "react";
import type { FormEvent, ReactElement } from "react";
import { Activity, CheckCircle2, Clock3, ListTodo, LockKeyhole, LogOut, SquareArrowOutUpRight } from "lucide-react";
import type { MissionConnectionStatus } from "../../hooks/useFactoryState";
import type { MissionDetailState } from "../../hooks/missionCatalogState";
import type { FactoryMissionSummary, MissionStatus } from "../../types/factory";

interface MissionPanelProps {
  missions: FactoryMissionSummary[];
  connection: MissionConnectionStatus;
  catalogGeneratedAt: string | null;
  missionDetails: Record<string, MissionDetailState>;
  logoutError: string | null;
  onAuthenticate: (password: string) => Promise<boolean>;
  onLogout: () => Promise<void>;
  onLoadDetail: (missionId: string) => Promise<void>;
}

const STATUS_META: Record<MissionStatus, { label: string; style: string }> = {
  preparing: { label: "Préparation", style: "border-factory-cyan/25 bg-factory-cyan/10 text-factory-cyan" },
  queued: { label: "En file", style: "border-factory-warn/25 bg-factory-warn/10 text-factory-warn" },
  running: { label: "En cours", style: "border-factory-cyan/25 bg-factory-cyan/10 text-factory-cyan" },
  retrying: { label: "Nouvelle tentative", style: "border-factory-warn/25 bg-factory-warn/10 text-factory-warn" },
  succeeded: { label: "Terminée", style: "border-factory-ok/25 bg-factory-ok/10 text-factory-ok" },
  failed: { label: "Échec", style: "border-factory-bad/25 bg-factory-bad/10 text-factory-bad" },
  cancelled: { label: "Annulée", style: "border-white/10 bg-white/[0.035] text-factory-mut" },
};

function formatUpdatedAt(value: string): string {
  const date = Date.parse(value);
  if (!Number.isFinite(date)) return "Date inconnue";
  return new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function connectionLabel(connection: MissionConnectionStatus): string {
  if (connection === "live") return "Lecture en direct";
  if (connection === "offline") return "Source indisponible";
  if (connection === "locked") return "Accès verrouillé";
  return "Maquette";
}

function connectionIcon(connection: MissionConnectionStatus): ReactElement {
  switch (connection) {
    case "live": return <Activity aria-hidden="true" className="h-3.5 w-3.5" />;
    case "offline": return <Clock3 aria-hidden="true" className="h-3.5 w-3.5" />;
    case "locked": return <LockKeyhole aria-hidden="true" className="h-3.5 w-3.5" />;
    case "mock": return <ListTodo aria-hidden="true" className="h-3.5 w-3.5" />;
  }
}

export default function MissionPanel({
  missions,
  connection,
  catalogGeneratedAt,
  missionDetails,
  logoutError,
  onAuthenticate,
  onLogout,
  onLoadDetail,
}: MissionPanelProps): ReactElement {
  const [loginError, setLoginError] = useState(false);
  const [expandedMissionId, setExpandedMissionId] = useState<string | null>(null);
  const runningCount = missions.filter((mission) => mission.status === "running").length;
  const hasVisibleMissionData = missions.length > 0
    || Object.values(missionDetails).some((detailState) => detailState.detail !== undefined);
  const canLock = connection === "live" || (connection !== "locked" && hasVisibleMissionData);

  async function handleLogin(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const form = event.currentTarget;
    const password = new FormData(form).get("password");
    form.reset();
    setLoginError(false);
    if (typeof password !== "string" || !(await onAuthenticate(password))) {
      setLoginError(true);
    }
  }

  return (
    <section aria-labelledby="missions-title" className="mt-6 rounded-2xl border border-factory-line/80 bg-factory-card/80 p-4 shadow-panel sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-factory-acc">Exécution</p>
          <h2 id="missions-title" className="mt-1 text-lg font-semibold text-white">Missions récentes</h2>
        </div>
        <div className="flex items-center gap-2">
          {canLock ? (
            <button
              type="button"
              onClick={() => void onLogout()}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-white/10 px-2.5 text-xs text-factory-mut transition hover:border-white/20 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-factory-cyan"
            >
              <LogOut aria-hidden="true" className="h-3.5 w-3.5" />
              Verrouiller
            </button>
          ) : null}
          <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-medium ${connection === "live" ? "border-factory-ok/25 bg-factory-ok/10 text-factory-ok" : "border-white/10 bg-white/[0.035] text-factory-mut"}`}>
            {connectionIcon(connection)}
            {connectionLabel(connection)}
          </span>
        </div>
      </div>

      {logoutError ? (
        <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-factory-bad/25 bg-factory-bad/5 px-3 py-2 text-xs text-factory-bad">
          <p>{logoutError}</p>
          <button
            type="button"
            onClick={() => void onLogout()}
            className="min-h-11 rounded-lg border border-factory-bad/30 px-3 py-2 font-medium hover:border-factory-bad/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            Réessayer la révocation
          </button>
        </div>
      ) : null}

      {connection !== "locked" ? (
        <div className="mt-4 flex flex-wrap gap-2 text-xs text-factory-mut">
          <span className="rounded-lg border border-white/[0.07] bg-black/15 px-3 py-2">
            {missions.length} mission{missions.length === 1 ? "" : "s"} autorisée{missions.length === 1 ? "" : "s"}
          </span>
          <span className="rounded-lg border border-white/[0.07] bg-black/15 px-3 py-2">
            {runningCount} en cours
          </span>
        </div>
      ) : null}

      {connection === "offline" ? (
        <p role="status" aria-live="polite" className="mt-3 rounded-lg border border-factory-warn/20 bg-factory-warn/5 px-3 py-2 text-xs text-factory-warn">
          {catalogGeneratedAt ? (
            <>
              Source indisponible. Les données de la dernière lecture sont conservées et peuvent être périmées. Dernière réponse catalogue générée le{" "}
              <time data-testid="catalog-generated-at" dateTime={catalogGeneratedAt}>{formatUpdatedAt(catalogGeneratedAt)}</time>.
            </>
          ) : "Source indisponible. Aucun catalogue valide reçu pendant cette session."}
        </p>
      ) : catalogGeneratedAt ? (
        <p className="mt-3 text-xs text-factory-mut">
          Réponse catalogue générée le{" "}
          <time data-testid="catalog-generated-at" dateTime={catalogGeneratedAt}>{formatUpdatedAt(catalogGeneratedAt)}</time>
        </p>
      ) : null}

      {connection === "locked" ? (
        <form onSubmit={handleLogin} className="mt-4 rounded-xl border border-factory-line px-4 py-4">
          <label htmlFor="mission-read-password" className="block text-sm font-medium text-white">
            Secret de lecture du cockpit
          </label>
          <p className="mt-1 text-xs text-factory-mut">
            Le mot de passe reste côté serveur; le navigateur reçoit uniquement une session temporaire.
          </p>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <input
              id="mission-read-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              className="min-h-11 min-w-0 flex-1 rounded-lg border border-white/15 bg-black/20 px-3 text-sm text-white placeholder:text-factory-mut focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-factory-cyan"
            />
            <button
              type="submit"
              className="min-h-11 rounded-lg bg-factory-cyan px-4 text-sm font-semibold text-slate-950 transition hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              Ouvrir la lecture
            </button>
          </div>
          {loginError ? (
            <p role="alert" className="mt-2 text-sm text-factory-bad">
              Accès refusé. Vérifiez le secret configuré sur le serveur local.
            </p>
          ) : null}
        </form>
      ) : missions.length === 0 ? (
        <p className="mt-4 rounded-xl border border-dashed border-factory-line px-4 py-5 text-sm text-factory-mut">
          {connection === "live"
            ? "Aucune mission dans les projets autorisés."
            : connection === "offline"
              ? "Aucune mission reçue avant l’indisponibilité de la source."
              : "Connectez le serveur local pour afficher les missions du runner."}
        </p>
      ) : (
        <ul className="mt-4 grid gap-2 lg:grid-cols-2">
          {missions.map((mission) => {
            const status = STATUS_META[mission.status];
            const details = missionDetails[mission.missionId];
            const expanded = expandedMissionId === mission.missionId;
            return (
              <li key={mission.missionId} className="min-w-0 rounded-xl border border-white/[0.07] bg-black/15 p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-medium text-white" title={mission.title}>{mission.title}</h3>
                    <p className="mt-1 truncate text-[11px] text-factory-mut">
                      {mission.projectId} · {mission.provider ?? "fournisseur inconnu"} · {mission.role}
                    </p>
                  </div>
                  <span className={`shrink-0 rounded-full border px-2 py-1 text-[10px] font-medium ${status.style}`}>
                    {status.label}
                  </span>
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-2 text-[10px] text-factory-mut">
                  <span className="inline-flex items-center gap-1.5">
                    {mission.status === "succeeded" ? <CheckCircle2 aria-hidden="true" className="h-3 w-3 text-factory-ok" /> : null}
                    Tentative {mission.attemptCount} · revue {mission.reviewLevel ?? "inconnue"}
                  </span>
                  <time dateTime={mission.updatedAt}>{formatUpdatedAt(mission.updatedAt)}</time>
                </div>
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={`mission-detail-${mission.missionId}`}
                  className="mt-3 min-h-11 w-full rounded-lg border border-factory-cyan/20 px-3 py-2 text-left text-xs font-medium text-factory-cyan transition hover:border-factory-cyan/50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-factory-cyan"
                  onClick={() => {
                    setExpandedMissionId(expanded ? null : mission.missionId);
                    if (!expanded) void onLoadDetail(mission.missionId);
                  }}
                >
                  {expanded ? "Masquer événements et preuve" : "Événements de reprise et preuve"}
                </button>
                {expanded ? (
                  <MissionEvidencePanel missionId={mission.missionId} state={details} onRefresh={onLoadDetail} />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

interface MissionEvidencePanelProps {
  missionId: string;
  state: MissionDetailState | undefined;
  onRefresh: (missionId: string) => Promise<void>;
}

function MissionEvidencePanel({ missionId, state, onRefresh }: MissionEvidencePanelProps): ReactElement {
  const detail = state?.detail;
  return (
    <div id={`mission-detail-${missionId}`} className="mt-3 min-w-0 rounded-lg border border-white/[0.08] bg-black/25 p-3 text-xs">
      {state?.status === "loading" ? <p role="status" className="text-factory-mut">Lecture des événements et de la preuve…</p> : null}
      {state?.status === "error" ? <p role="alert" className="text-factory-warn">Détail indisponible. Réessayez lorsque la passerelle répondra.</p> : null}
      {state?.status === "notAvailable" ? <p role="status" className="text-factory-mut">Détail introuvable ou inaccessible pour cette session.</p> : null}
      {state?.stale ? (
        <div role="status" className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-factory-warn/20 bg-factory-warn/5 px-3 py-2 text-factory-warn">
          <p>Le résumé a changé depuis cette lecture. Ce détail est périmé.</p>
          <button
            type="button"
            onClick={() => void onRefresh(missionId)}
            className="min-h-11 rounded-lg border border-factory-warn/30 px-3 py-2 font-medium hover:border-factory-warn/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            Actualiser le détail
          </button>
        </div>
      ) : null}
      {detail ? (
        <>
          {detail.consistency === "refreshing" ? (
            <p role="status" className="text-factory-warn">La mission a changé pendant la lecture. Actualisez le détail avant de conclure.</p>
          ) : null}
          {detail.recoveryEvidence.status === "confirmed" ? (
            <p role="status" className="break-words text-factory-ok">
              Reprise confirmée par les événements runtime : tentative {detail.recoveryEvidence.interruptedAttemptNo} interrompue le {formatUpdatedAt(detail.recoveryEvidence.interruptedAt ?? "")}, remise en file le {formatUpdatedAt(detail.recoveryEvidence.requeuedAt ?? "")}, puis tentative {detail.recoveryEvidence.resumedAttemptNo} {detail.recoveryEvidence.resumedAttemptStatus === "succeeded" ? "terminée" : "démarrée"}.
            </p>
          ) : detail.recoveryEvidence.status === "requeued" ? (
            <p role="status" className="break-words text-factory-warn">
              Interruption et remise en file observées pour la tentative {detail.recoveryEvidence.interruptedAttemptNo}; aucune tentative suivante démarrée n’est encore attestée.
            </p>
          ) : (
            <p role="status" className="text-factory-mut">
              Reprise non confirmée par l’historique disponible; le statut de mission seul ne suffit pas.
            </p>
          )}
          {detail.historyMayBeTruncated ? <p className="mt-2 text-factory-warn">Historique potentiellement tronqué.</p> : null}
          {detail.events.some((event) => event.kind === "task.interrupted" || event.kind === "task.requeued") ? (
            <ul className="mt-2 grid gap-1 text-[11px] text-factory-mut">
              {detail.events.filter((event) => event.kind === "task.interrupted" || event.kind === "task.requeued").map((event) => (
                <li key={event.id} className="break-words">
                  {event.kind} · tentative {event.attemptNo ?? "inconnue"} · {formatUpdatedAt(event.createdAt)}
                </li>
              ))}
            </ul>
          ) : null}
          <div className="mt-3 border-t border-white/[0.07] pt-3">
            {detail.proof ? (
              <a
                href={detail.proof.href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-lg border border-factory-cyan/25 px-3 py-2 text-factory-cyan hover:border-factory-cyan/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-factory-cyan"
                data-testid="mission-proof-link"
              >
                <SquareArrowOutUpRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                <span className="break-all">Ouvrir la preuve · commit {detail.proof.commitSha.slice(0, 12)}</span>
              </a>
            ) : (
              <p className="break-words text-factory-mut">Aucune référence de livrable autorisée n’est fournie pour ce projet.</p>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
