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

Rejeu réalisé sur la base applicative `76f424488a831d026a0e3a80c0a1b8caec182d19` dans le worktree C6. Le runner `pnpm exec node orchestration/evidence/run-c6-browser-proof.mjs` automatise Chrome headless via le protocole DevTools intégré à Node; aucune dépendance supplémentaire n'a été installée. Il démarre Vite sur `localhost:4176`, le gateway sur `localhost:8787` et le runtime factice sur `127.0.0.1:8791`.

Le mot de passe et le Bearer sont générés aléatoirement en mémoire à chaque exécution; aucune valeur n'est imprimée ou enregistrée. Les enfants gateway/runtime reçoivent uniquement `HOME`, `PATH`, `TMPDIR` et les paramètres synthétiques. Avant Vite, le runner retire les variables `VITE_*` héritées et ne définit que la base API localhost et le délai de polling. Vite reçoit un `envDir` temporaire vérifié vide et un `cacheDir` dans ce même répertoire; il ne charge donc pas le `.env.local` du dépôt. Chrome utilise un profil temporaire distinct, le réseau d'arrière-plan est désactivé et des règles DNS refusent les hôtes externes. Le runner vérifie que les requêtes réseau de la page ne ciblent que `localhost` ou `127.0.0.1`.

Assertions observées par Chrome/CDP :

1. L'écran initial contient « Secret de lecture du cockpit » et n'affiche pas la mission mock.
2. Le login avec le mot de passe synthétique ouvre « Lecture en direct » et affiche `Synthetic browser proof mission` dans le projet `c6-proof`.
3. Chrome reçoit HTTP 200 sur `/api/missions?limit=8`; le corps backend contient l'UUID `123e4567-e89b-12d3-a456-426614174000`, le titre et le projet synthétiques attendus.
4. L'API Chrome `Network.getAllCookies` rapporte `__Host-FactoryMissionSession`, domaine host-only `localhost`, `Path=/`, `Secure=true`, `HttpOnly=true`, `SameSite=Strict`. Après rechargement, la même mission et l'état « Lecture en direct » restent visibles; les en-têtes réseau montrent le cookie joint à la requête `/api/missions?limit=8` et sa réponse est HTTP 200.
5. Le mock rapporte `2 authenticated GET /v1/missions request(s)`; les assertions de destinations réseau externes passent.
6. Le runner confirme les ports 4176, 8787 et 8791 fermés avant son démarrage et après le nettoyage complet.

La course observée par la revue (`Inspected target navigated or closed`) venait d'une évaluation lancée pendant le remplacement du contexte de page lors du reload. Le runner attend désormais `Page.loadEventFired`, puis la création d'un nouveau contexte JavaScript par `Runtime.executionContextCreated`, avant toute évaluation. Les erreurs CDP ne sont pas ignorées. La réponse et l'en-tête Cookie sont corrélés par le même `requestId`; la requête doit avoir commencé après le timestamp de chargement, finir en HTTP 200 et contenir le cookie attendu. Le corps de cette même réponse est ensuite vérifié pour la mission synthétique.

Sorties et codes :

- `pnpm exec node --check orchestration/evidence/run-c6-browser-proof.mjs` et `pnpm exec node --check orchestration/evidence/c6-runtime-mock.mjs` — code 0.
- `pnpm exec node orchestration/evidence/run-c6-browser-proof.mjs` — trois exécutions consécutives, chacune code 0; chacune a produit les sorties PASS écran initial, login/mission, cookie lié au GET post-reload et réponse 200, ports fermés avant/après, puis `PASS preuve navigateur C6 complète`. Le mock a compté deux GET authentifiés par exécution. Après chaque run, `ps -axo pid,command` n'a trouvé aucun Chrome C6 portant le chemin de profil temporaire.
- `pnpm run lint` — code 0, `$ oxlint` sans erreur.
- `pnpm test:server` — code 0 : 3 passés, 0 échec, 0 ignoré; durée 161.519958 ms.
- `git diff --check` et `git diff --cached --check` — code 0, aucune sortie d'erreur.

Le parcours normal automatisé sort avec le code 0. Le gestionnaire de SIGINT/SIGTERM nettoie les services puis laisse respectivement 130/143 comme code de sortie; aucun signal manuel n'a été nécessaire pendant le rejeu vert. Limite : preuve locale avec Chrome et données synthétiques; elle n'établit ni comportement de production ni disponibilité externe.
