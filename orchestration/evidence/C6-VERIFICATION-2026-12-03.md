# C6 — reçu de vérification

Date : 2026-12-03 (Europe/Paris)

## Révisions examinées

- Cockpit : code testé puis commité sur `codex/c6-cockpit-ui` en `c71aa9fa2835db1a3a317a9939c152d557aea5f6`; parent `e7e85585fa7f0227f0e7a6cf85e8ba79541985e4`.
- Empreinte SHA-256 du patch source (fichiers applicatifs, configuration et tests, avant ajout de ce reçu) :
  `bbc3fdc9b8ec6e9ee0d55231913026ef1bde1afc98781208e9417058f61fbb36`.
- Runtime : SHA `3823dfb188330d300dab03ec257a7793c4aaa1b6`, branche `codex/c6-secure-readonly-gateway`.

## Sorties de commandes

Toutes les commandes JavaScript ont été lancées avec `pnpm`.

### Cockpit

`pnpm test:server` — code 0 :

```text
tests 3
pass 3
fail 0
duration_ms 178.202792
```

Les trois tests couvrent le relais désactivé/exposition réseau, le refus des mots de passe invalides et l’expiration à 30 minutes, puis l’authentification, les attributs du cookie, le rejet d’un `Origin` forgé, le logout et le filtrage du schéma renvoyé.

`pnpm run lint` — code 0 : `oxlint`, aucune sortie d’erreur.

`pnpm run build` — code 0 : TypeScript et Vite 8.3.8; 2 142 modules transformés.

`git diff --check` — code 0, aucune sortie.

### Runtime

`pnpm run build` — code 0 (`tsc -p tsconfig.json`).

`pnpm test` — code 0 :

```text
Test Files  57 passed (57)
Tests       685 passed | 52 skipped (737)
Duration    63.03s
```

`pnpm exec vitest run tests/cockpit-read-api.test.ts` — code 0 : 11/11 tests.

`pnpm exec vitest run tests/service.test.ts -t 'filtre les pages SQLite par projet avant de calculer la position suivante'` — code 0 : 1 test passé, 61 ignorés par le filtre.

Le test complet affiche aussi des avertissements existants sur les signaux d’arrêt de fixtures et sur la dépréciation Node `DEP0147` pour `fs.rmdir` récursif; aucun n’a fait échouer la suite.

## Portée

Les contrôles ont utilisé un faux runtime local. Aucun appel à staging ou production. Les mesures de disponibilité, charge, latence de production et équivalence ECC2 restent `unknown`.

## Preuve navigateur locale — 2026-12-03

Rejeu réalisé sur le commit applicatif `e174336ed3e5332538341c4e60acb16cf5dfa8e6` dans le worktree C6. Le runner reproductible est `pnpm exec node orchestration/evidence/run-c6-browser-proof.mjs`; il démarre le cockpit Vite sur `localhost:4176`, le gateway sur `localhost:8787` et un runtime factice sur `127.0.0.1:8791`. Le runner crée en mémoire un mot de passe de test et un Bearer aléatoires, passe aux processus enfants un environnement réduit à `HOME`, `PATH`, `TMPDIR` et ces valeurs synthétiques, et ne journalise pas le Bearer. Aucun `.env.local` n'est lu par ce runner et aucun endpoint distant n'est configuré.

Observations dans Chrome réel :

1. Avant connexion, l'écran présente le formulaire « Secret de lecture du cockpit » et aucune mission synthétique.
2. Après saisie du mot de passe éphémère affiché par le runner, l'écran passe à « Lecture en direct » et montre exactement la mission `Synthetic browser proof mission` (`projectId: c6-proof`, `missionId: 123e4567-e89b-12d3-a456-426614174000`).
3. Après rechargement complet de `http://localhost:4176/`, le même état authentifié et la même mission sont de nouveau visibles. Le runtime factice a journalisé des requêtes `authenticated GET /v1/missions`; cela atteste que le gateway a transmis son Bearer synthétique et répondu au poll du cockpit.

La preuve combine le navigateur et les contrôles serveur déjà exécutés : `src/hooks/useFactoryState.ts` envoie les requêtes avec `credentials: "include"` (lignes 146 et 178); `server/missionSessions.ts` émet `__Host-FactoryMissionSession` avec `Secure; HttpOnly; SameSite=Strict`, `Path=/` et sans `Domain` (ligne 124); le test serveur précédent a vérifié ces attributs ainsi que login/logout et CORS. La survie au rechargement confirme fonctionnellement que Chrome a conservé et renvoyé la session. Le contenu d'un cookie HttpOnly n'est pas lisible depuis JavaScript de page; l'outil navigateur n'a pas fourni de lecture directe de son panneau de stockage. Aucune valeur de mot de passe ou de jeton temporaire n'est conservée dans ce reçu.

Commandes de cette vérification :

- `pnpm exec node orchestration/evidence/run-c6-browser-proof.mjs` — le runner a affiché `READY frontend=http://localhost:4176 gateway=http://localhost:8787 runtime-mock=http://127.0.0.1:8791`; arrêt manuel par Ctrl+C, code 130 côté terminal.
- Sortie mock observée : `synthetic runtime: authenticated GET /v1/missions received` (répétée pendant le polling); le mock renvoie HTTP 200 et le document synthétique ci-dessus.
- Vérification après arrêt : ports TCP 4176, 8787 et 8791 fermés.
- `pnpm run lint` — code 0, `$ oxlint` sans erreur.
- `pnpm test:server` — code 0 : 3 tests passés, 0 échec, 0 ignoré, durée 176 ms.
- `pnpm exec node --check orchestration/evidence/c6-runtime-mock.mjs` et `pnpm exec node --check orchestration/evidence/run-c6-browser-proof.mjs` — code 0 tous deux.
- `git diff --check` avant staging, puis `git diff --cached --check` incluant les deux nouveaux scripts — code 0, aucune sortie d'erreur.

Limite : cette preuve établit le parcours local Chrome avec données synthétiques, pas un comportement de production, une disponibilité externe ou une isolation contre un logiciel malveillant exécuté sous le même compte utilisateur.
