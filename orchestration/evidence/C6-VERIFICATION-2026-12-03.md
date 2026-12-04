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

## Fraîcheur, disponibilité et reprise affichée — C6

Base C6 examinée : `73798adbc5db43797e1f7360401a9985ed2eea9c`. Contrat C4 lu en lecture seule depuis `agent-architecture` à `e8170c8f15c1407150a42acab3f31c85fa675ebb`; son worktree était propre et aucun fichier C4 n'a été modifié.

### Contrat et limite projet → preuve

Le contrat C4 v1 autorise des champs de tâche tels que `deliverableCommit` et `reviewFiles` sous réserve des permissions du client. Il sépare le résultat (`get_result`), exclut les chemins locaux du résumé et précise que les permissions du futur cockpit restent à définir. Les événements (`events[]`, `lastReliableEvent`) sont la source du type d'événement de transition; le statut seul ne prouve pas sa cause.

La projection C6 actuelle expose seulement `missionId`, `projectId`, `title`, `status`, `provider`, `attemptCount`, `reviewLevel` et `updatedAt`, ainsi que l'enveloppe `generatedAt`. Elle n'expose aucun événement, commit livrable, fichier de revue, résultat ni URL de preuve. L'accès C6 est une session générale par mot de passe, sans autorisation par projet ou référence d'artefact. `projectId` reste donc un identifiant textuel. Aucun lien projet → preuve sûr et vérifié n'est disponible dans ces sources; en construire un élargirait les données exposées et inventerait la destination. Il faut d'abord une extension contractuelle C4 versionnée qui définit une référence de preuve sûre, sa résolution vers une destination canonique et les règles d'autorisation par projet/artefact. Cette navigation reste bloquée à cette dépendance.

### Comportement livré et prouvé

- Le client valide puis conserve le `generatedAt` renvoyé par le gateway. Il l'affiche comme date de génération de la **réponse catalogue du gateway**. Ce champ est établi par `server/runtimeMissions.ts` au moment de la réponse; il n'atteste pas l'heure de génération interne du catalogue source.
- Sur réponse source indisponible ou expiration du poll, le client conserve le dernier catalogue valide, marque les données comme potentiellement périmées et garde visible son horodatage. Le délai par requête vaut 80 % de l'intervalle de polling, plafonné à 10 s; l'annulation d'une ancienne requête par un poll plus récent n'est pas prise pour une panne. À la prochaine réponse valide, le catalogue, l'horodatage et l'état de connexion se rafraîchissent. Un 401 ou logout efface les données et le timestamp.
- Le statut runtime `retrying` s'affiche « Nouvelle tentative » avec son compteur et `updatedAt`. Le mock C6 a exercé `retrying` puis `running` après une période de source indisponible. Cela prouve l'affichage du statut et le rafraîchissement du lecteur; cela ne prouve pas l'événement `task.interrupted` ni sa causalité, car l'API C6 actuelle ne projette pas `events[]`/`lastReliableEvent`.
- Chrome a exercé login, réponse valide, reload/session cookie, erreur upstream 503, conservation/stale visible et retour du mock en état `running` avec compteur mis à jour. Les fixtures et commandes restent sur loopback.

### Contrôles de cette extension

- `pnpm exec node --test tests/missionCatalogState.test.ts` — code 0 : 3 passés, durée 92.2545 ms.
- `pnpm test:server` — code 0 : 3 passés, 0 échec, 0 ignoré; durée 158.016959 ms.
- `pnpm run build` — code 0; `tsc -b`, Vite 8.3.8, 2 143 modules transformés, 380 ms.
- `pnpm run lint`, les deux `pnpm exec node --check ...`, `git diff --check` — code 0.
- Rejeu final `pnpm exec node orchestration/evidence/run-c6-browser-proof.mjs` — code 0 : PASS écran initial, login/mission, cookie après reload et réponse HTTP 200, source indisponible avec snapshot périmé conservé, retour source avec `running`/tentative 3, destinations loopback, ports 4176/8787/8791 fermés avant/après. Le mock a reçu 4 GET authentifiés durant le scénario.

### Enregistrement Git

- Commit local du code et des preuves : `b344fce46b4f6b70e80680b8a07dfdc0864ac917` (parent/base C6 : `73798adbc5db43797e1f7360401a9985ed2eea9c`). Aucun push ni publication. Le nouveau HEAD qui inclut cette ligne de reçu est consigné sur la carte Notion C6.

## Reprise des critères interruption/preuve — prévol du 2026-12-03

> État historique au moment de ce prévol. La section « Extension minimale proposée (contrat v2, non implémentée) » ci-dessous a été réalisée depuis dans le lot C6; la vérification finale se trouve dans « Implémentation v2 et preuve navigateur ».

Prévol effectué depuis C6 `6a9667092e66478f8f7e484dc1491af043ab6f4c`; worktree propre. C4 lu en lecture seule à `e8170c8f15c1407150a42acab3f31c85fa675ebb`; son worktree est resté propre et inchangé.

### Constat de compatibilité

- Le backend C6 ne route que `GET /api/missions` et reçoit du runtime `GET /v1/missions`; il valide `cockpitContractVersion: 1` et projette une liste compacte. Il n'existe dans ce dépôt ni route C6 de détail par mission, ni lecture d'événements ou tentatives. Voir `server/factoryState.ts` et `server/runtimeMissions.ts`.
- C4 décrit `list_task_events`, `list_task_attempts` et `get_task` comme outils MCP. Les types réels `TaskEvent` et `PublicTask` contiennent les champs nécessaires; le scénario C4 de `tests/service-deliverable.test.ts` produit et vérifie `task.interrupted`, `task.requeued`, puis l'essai terminal. C4 n'expose cependant pas de route HTTP runtime pour ces détails au consommateur C6. Une fixture du mock C6 ne prouverait donc pas une reprise issue de la source runtime.
- Le runtime expose `deliverableCommit` et `reviewFiles` dans `PublicTask`; la liste C6 les élimine. C4 laisse explicitement les permissions du futur cockpit à définir. Le mot de passe C6 actuel ouvre une session générale, sans identité ni permission propre au projet. Il n'y a pas de référence canonique de dépôt configurée pour transformer un commit en lien sûr.

### Extension minimale proposée (contrat v2, non implémentée)

1. Préserver `/v1/missions`, `/api/missions` et le rendu v1 sans changement. Ajouter une lecture de détail explicitement versionnée, par exemple `GET /v2/missions/{missionId}/cockpit`, strictement en lecture seule; le relais C6 correspondant doit être une route distincte et ne jamais faire de repli silencieux vers v1.
2. Autoriser les projets par une allowlist serveur explicite `projectId → repositoryId + origine canonique HTTPS`. Le endpoint vérifie l'autorisation avant la lecture et revalide que le `projectId` runtime correspond à la mission demandée; il renvoie 404 pour mission absente ou non autorisée. Avec la session actuelle, cette règle autorise explicitement l'ensemble configuré à tout détenteur du mot de passe partagé; une permission distincte par personne nécessiterait aussi une identité utilisateur, absente aujourd'hui.
3. V2 ne renvoie que le résumé nécessaire, une `recoveryEvidence` compacte calculée sur les événements durables (`task.interrupted` et `task.requeued`), et un `proofRef` `{ repositoryId, commitSha }` quand `deliverableCommit` existe. Les événements HTTP ne gardent que `missionId`, type, date et `attemptNo`; l'ID d'événement source et `attemptId` restent internes à la corrélation et sont retirés avant transmission. Si l'événement est absent, l'historique indisponible/tronqué ou l'association d'essai non démontrable, renvoyer `unknown`, jamais déduire la reprise de `status=retrying/running`.
4. C6 ne construit un lien qu'à partir du `repositoryId` autorisé et de l'origine canonique configurée côté serveur, après validation stricte du SHA. Aucun `href` arbitraire fourni par le runtime, chemin local, `reviewFiles`, prompt, message d'erreur détaillé, résultat ni secret n'est renvoyé au navigateur. Le lien mène au commit canonique; l'accès au dépôt reste soumis aux droits déjà détenus par le navigateur.
5. Conditions d'acceptation : v1 reste byte-shape compatible; projet autorisé + preuve réelle ouvre la destination canonique; autre projet/SHA invalide/URL injection échoue fermé; événement `task.interrupted` absent ou mal corrélé n'affiche jamais « reprise confirmée »; événement réel issu d'une mission synthétique interrompue puis redémarrée est affiché avec ses timestamps; aucun prompt/résultat/chemin local ne figure dans les réponses ou traces navigateur.

### Décision et dépendance

Pas de code ni de faux scénario navigateur ajouté pour ces deux critères : l'implémentation sûre nécessite d'abord une projection v2 fournie par C4 (ou une décision explicite d'ajouter un adaptateur HTTP MCP au périmètre C4), puis une décision d'autorisation par projet et une configuration de dépôt canonique. Ces changements dépassent le worktree C6 autorisé dans cette reprise. La preuve navigateur C6 déjà enregistrée établit seulement le parcours local v1, le stale state et le retour synthétique `retrying → running`; elle ne ferme ni l'événement runtime réel ni la navigation projet→preuve. C6 reste ouvert. Prochaine étape testable : faire approuver/implémenter le contrat runtime v2 côté C4, puis intégrer son endpoint C6 et rejouer les cas positifs/négatifs ci-dessus avec runtime synthétique réel.

### Implémentation v2 et preuve navigateur — 2026-12-03

État : implémentation C6 complète dans deux branches locales, en attente d'une revue formelle indépendante. Aucun push, PR ni déploiement.

- Gateway `agent-architecture`, base `3823dfb188330d300dab03ec257a7793c4aaa1b6`, branche `codex/c6-secure-readonly-gateway`, commit v2 `c10f6e2f1797f7d1502f71ca84900d9d7c105db5`.
- Cockpit, base avant l'extension `8fbd0f85584de866e56826ddf2fc7b6eab481e29`, branche `codex/c6-cockpit-ui`, commit code `2643535a236a099bfff54a5f50406ae0d7d14a0d`.
- Le contrat [COCKPIT-READ-API-V2.md](../../../../c6-secure-readonly-gateway/agent-architecture/docs/COCKPIT-READ-API-V2.md) ajoute des routes de lecture v2 sans changer les formes v1. Le gateway exige une allowlist de projets non vide, filtre SQLite avant tri/pagination/curseur, vérifie le projet avant le détail, et renvoie le même 404 pour mission absente ou non autorisée. La preuve est `null` par défaut; un lien n'est construit qu'à partir d'un commit SHA réel et d'un dépôt GitHub canonique configuré pour le projet autorisé.
- Le cockpit charge le détail uniquement à la demande authentifiée. La projection retire les identifiants internes des événements/tentatives et n'expose que les numéros d'essai, fournisseurs validés, état, dates et types d'événement. Elle ne transmet ni prompt, résultat complet, token, session, chemin absolu, payload ou identifiant arbitraire. Les champs non connus restent `unknown`/absents; les liens externes ne sont ouverts que par clic utilisateur.
- Le scénario d'intégration gateway réutilise le service et SQLite temporaires : mission interrompue, redémarrage/reprise, événements persistés `task.interrupted` et `task.requeued`, tentative 2 terminée, commit du livrable observé, zéro nouveau démarrage fournisseur dupliqué. Sortie observée : `attempts=2; duplicateStarts=0; initialize-to-terminal=268ms`.
- Le runner Chrome/CDP v2 vérifie l'écran sans session, le login synthétique, le cookie `__Host-` Secure/HttpOnly/SameSite Strict, son envoi après reload, le GET catalogue v2 authentifié HTTP 200, le détail v2 HTTP 200, les événements `task.interrupted → task.requeued`, la reprise confirmée et le lien commit canonique synthétique. Il garde le lien sans le suivre; le navigateur n'a effectué aucune requête hors loopback.
- L'échec du runtime (503) conserve le snapshot et son `generatedAt` après le premier 503 et un poll supplémentaire; au retour, le catalogue redevient live et son horodatage avance.
- Inspection visuelle des captures Chrome (ensuite supprimées du dossier temporaire) et assertions : mobile `390×844`, `scrollWidth=390`; tablette `768×1024`, `scrollWidth=768`; bureau `1440×1100`, `scrollWidth=1440`. Le lien de preuve reste dans le viewport à chaque largeur.

Contrôles du cockpit final : `pnpm exec node --test tests/missionCatalogState.test.ts` — 5/5; `pnpm test:server` — 4/4; `pnpm exec tsc --ignoreConfig --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --allowImportingTsExtensions --types node server/runtimeMissions.ts server/missionSessions.ts server/runtimeMissions.test.ts` — code 0; `pnpm run lint` — code 0 sans avertissement; `pnpm run build` — code 0; `pnpm exec node --check orchestration/evidence/run-c6-browser-proof.mjs` et `pnpm exec node --check orchestration/evidence/c6-runtime-mock.mjs` — code 0; `git diff --check` — code 0. Le runner navigateur final `pnpm exec node orchestration/evidence/run-c6-browser-proof.mjs` — code 0, toutes assertions PASS, ports 4176/8787/8791 fermés après arrêt.

Le gateway avait également passé sa suite complète au commit `c10f6e2f1797f7d1502f71ca84900d9d7c105db5` : 57 fichiers, 690 tests passés, 52 ignorés, ainsi que typecheck, build et scénario d'intégration ciblé. Ces mesures décrivent des fixtures synthétiques locales; elles ne mesurent pas la production. L'allowlist actuelle est partagée par tout détenteur du Bearer runtime : ce contrat ne crée pas une identité utilisateur ni des ACL par personne.

Empreinte SHA-256 du patch v2 du cockpit (11 fichiers applicatifs/tests/runner entre `8fbd0f85584de866e56826ddf2fc7b6eab481e29` et `2643535a236a099bfff54a5f50406ae0d7d14a0d`) : `ca4e9506a5e2a742f227ee32d544fd4640371009af0ef5d26916af75a1f4a018`.

Rejeu final après intégration du HEAD `2643535a236a099bfff54a5f50406ae0d7d14a0d` : `pnpm exec node orchestration/evidence/run-c6-browser-proof.mjs` code 0; toutes assertions login, session post-reload, v2, interruption/reprise, preuve, stale/recovery, trois largeurs et ports fermés PASS. Le contrôle TypeScript strict ciblé et `pnpm test:server` ont aussi été relancés après le refactor final et sont verts.

### Porte de revue indépendante

Demandes enregistrées le 2026-12-03, toutes deux arrêtées avant revue du code par la limite hebdomadaire Claude (« You've hit your weekly limit · resets 9pm (Europe/Paris) »); il n'y a pas de verdict ni de constat de code :

- Gateway : `2026-12-03-codex-c6-gateway-v2-project-scoped-recovery-an-c10f6e2`, base `3823dfb188330d300dab03ec257a7793c4aaa1b6`, head `c10f6e2f1797f7d1502f71ca84900d9d7c105db5`.
- Cockpit : `2026-12-03-codex-c6-cockpit-v2-recovery-events-and-proof--94591d1`, base `8fbd0f85584de866e56826ddf2fc7b6eab481e29`, head `94591d1d4a55a1387e812ffa2521e6b4587886b6`.

C6 reste **En cours** jusqu'à l'obtention et au traitement de revues indépendantes avec verdict sur les deux commits. Aucune soumission, publication, PR ou fusion n'a été tentée.

## Correctifs C6 cockpit UI après revue — 2026-12-04

Base UI examinée : `eadda22feee20067d52c14cb9d8111227537422c`, branche `codex/c6-cockpit-ui`; worktree propre au démarrage. Aucun changement dans le worktree gateway.

- Le verrouillage masque le catalogue, l'horodatage et les détails avant l'appel de logout, désactive les polls jusqu'à une authentification réussie, annule les requêtes en vol et augmente un epoch. Les réponses catalogue et détail avec un epoch ancien sont ignorées; le reducer refuse aussi une action catalogue tardive. Un échec HTTP/réseau de révocation apparaît dans le cockpit avec une action de nouvelle tentative.
- Le bouton `Verrouiller` reste affiché sauf dans les états `locked` et `mock`; il reste donc accessible hors ligne, même sans missions visibles, afin de demander la révocation. Un nouveau résumé catalogue qui ne correspond plus au résumé du détail marque celui-ci périmé et expose `Actualiser le détail`.
- Le relais transforme l'`attemptId` runtime validé en `attemptNo` numérique et ne transmet ni `attemptId` ni l'identifiant d'événement source. Le test vérifie la réponse HTTP réelle : type, date et `attemptNo` sont présents; `attemptId` et la chaîne brute `missionId:attemptNo` sont absents.
- Un 404 détail du runtime devient le même code générique `MISSIONS_DETAIL_NOT_FOUND_OR_INACCESSIBLE`; la réponse ne contient ni identifiant ni message amont. Les 5xx restent `503 MISSIONS_SOURCE_UNAVAILABLE`, distincts de l'état cockpit `notAvailable` affichant « Détail introuvable ou inaccessible pour cette session ».

### Contrôles ciblés

- `pnpm exec node --test tests/missionCatalogState.test.ts` — code 0, 7/7.
- `pnpm run test:server` — code 0, 4/4.
- `pnpm run lint` — code 0, aucune alerte après suppression d'une dépendance React devenue inutile.
- `pnpm exec tsc --noEmit -p tsconfig.app.json` — code 0.
- `pnpm exec tsc --ignoreConfig --noEmit --target es2023 --lib es2023 --types node --module esnext --moduleResolution bundler --allowImportingTsExtensions --verbatimModuleSyntax --strict --skipLibCheck --noUnusedLocals --noUnusedParameters --erasableSyntaxOnly --noFallthroughCasesInSwitch server/*.ts` — code 0.
- `git diff --check` — code 0.

Deux premières formulations du typecheck serveur n'ont pas compilé le code : TypeScript 7 a d'abord renvoyé TS5112 lorsque des fichiers étaient passés avec un `tsconfig.json` présent; une variante `NodeNext` a ensuite échoué sur des imports `.ts` résolus en mode Bundler. La vérification finale ci-dessus utilise le mode de résolution du projet et passe.

Limites : contrôles locaux synthétiques; aucun test navigateur n'a été relancé pour ces changements UI et aucune donnée staging/production n'a été utilisée. C6 reste **En cours** en attente des revues indépendantes requises; aucun push, PR ou merge.
