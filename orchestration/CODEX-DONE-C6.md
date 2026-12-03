# C6 — Accès de lecture au cockpit

Date : 3 décembre 2026

## Livré localement

- `agent-architecture` : API HTTP facultative du runtime, désactivée par défaut, liée à `127.0.0.1`, authentifiée par Bearer et limitée à une allowlist de `projectId`. Le filtre SQLite s'applique avant tri et curseur. L'API ne publie pas les prompts, résultats, sessions, usages, textes libres de revue, branches ou commits.
- `usine-projets-dashboard` : relais serveur-à-serveur vers le runtime, écoute locale, origines localhost exactes, schéma réduit et panneau **Missions récentes** actualisé toutes les 30 secondes.
- Retrait de `VITE_APPROVE_TOKEN`, qui aurait été intégré au bundle public. Le feu vert du quai reste une simulation locale, validée par l'origine exacte.
- Le site GitHub Pages garde le mode maquette; aucune URL publique ne reçoit les missions.

## Vérifications

- Runtime : `pnpm run build` réussi.
- Runtime : `pnpm test` — 685 réussis, 52 ignorés sur 737.
- API runtime : 11 tests ciblés réussis; filtre SQLite et curseur : 1 test réussi.
- Cockpit : `pnpm run build`, `pnpm lint` et `pnpm run test:server` réussis; 2 tests du relais.
- Contrôle TypeScript serveur, `node --check` et intégration locale avec faux runtime réussis.
- `git diff --check` réussi sur les deux worktrees.

## État

Branches locales : `codex/c6-secure-readonly-gateway` depuis `e8170c8` et
`codex/c6-cockpit-ui` depuis `061573f`. Revue indépendante à demander après la
réouverture du service. Aucun push, PR ou déploiement effectué.
