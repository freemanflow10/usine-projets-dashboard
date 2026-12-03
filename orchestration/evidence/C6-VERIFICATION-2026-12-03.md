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
