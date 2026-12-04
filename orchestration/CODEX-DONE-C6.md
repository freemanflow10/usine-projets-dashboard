# C6 — Accès de lecture au cockpit

Date : 3 décembre 2026

## État du lot

La revue de sécurité initiale a révélé que le proxy utilisait `Origin` comme autorisation : un client non navigateur pouvait forger cet en-tête et lire les missions. Le test existant le faisait déjà. Le contrôle `Origin` est maintenant limité au rôle CORS/CSRF; la lecture exige une authentification serveur.

Le dashboard demande un secret local aléatoire (32 à 256 octets). Le serveur vérifie le secret en temps constant et délivre une session opaque de 30 minutes dans un cookie host-only `Secure; HttpOnly; SameSite=Strict`. Le jeton Bearer runtime reste côté serveur. Les sessions expirées ou déconnectées vident les missions du navigateur. Les interfaces restent locales; GitHub Pages conserve la maquette.

## Vérifications récentes

- Cockpit, correctif `c71aa9fa2835db1a3a317a9939c152d557aea5f6`, basé sur `e7e85585fa7f0227f0e7a6cf85e8ba79541985e4` : `pnpm test:server` 3/3, `pnpm run lint`, `pnpm run build` et `git diff --check` réussis.
- Runtime C6 v2, branche `codex/c6-secure-readonly-gateway`, commit `c10f6e2f1797f7d1502f71ca84900d9d7c105db5`, base `3823dfb188330d300dab03ec257a7793c4aaa1b6` : suite complète 690 réussis, 52 ignorés, typecheck/build, filtres projet, autorisation, redaction et reprise interrompue/rejouée vérifiés.
- Reçus et sorties utiles : [C6-VERIFICATION-2026-12-03.md](evidence/C6-VERIFICATION-2026-12-03.md). L’empreinte SHA-256 du patch source testé y est consignée.
- Preuve navigateur locale automatisée le 2026-12-03 : runner Chrome/CDP vérifie écran non authentifié, login, réponse 200 et mission synthétique, attributs du cookie via l'API DevTools, envoi du cookie après rechargement, destinations loopback et fermeture des ports. Vite reçoit un `envDir` vide et un cache temporaires pour exclure `.env.local`. Runner : [run-c6-browser-proof.mjs](evidence/run-c6-browser-proof.mjs); runtime mock : [c6-runtime-mock.mjs](evidence/c6-runtime-mock.mjs); résultats dans le reçu.
- Cockpit v2, branche `codex/c6-cockpit-ui`, commit code `2643535a236a099bfff54a5f50406ae0d7d14a0d`, base de l'extension `8fbd0f85584de866e56826ddf2fc7b6eab481e29` : détail à la demande, événements d'interruption/remise en file et tentative suivante; lien commit canonique seulement si autorisé; champs bruts et identifiants internes non transmis.
- Fraîcheur C6 : `generatedAt` du catalogue reste visible pendant un 503 avec snapshot conservé, puis se rafraîchit après retour. Le runner navigateur v2 contrôle aussi le cookie après reload et les vues 390×844, 768×1024, 1440×1100 sans débordement horizontal.
- Vérifications UI au HEAD ci-dessus : parser 5/5, serveur 4/4, TypeScript serveur strict, lint sans avertissement, build, syntaxe des runners et navigateur complet — tous codes 0. Détails et limites dans [C6-VERIFICATION-2026-12-03.md](evidence/C6-VERIFICATION-2026-12-03.md).

## État de publication

Les deux branches sont locales. Les demandes de revue formelle des SHAs `c10f6e2f1797f7d1502f71ca84900d9d7c105db5` et `94591d1d4a55a1387e812ffa2521e6b4587886b6` ont échoué avant verdict, car Claude a atteint sa limite hebdomadaire; C6 reste En cours. Aucun push, PR ni déploiement n’a été effectué. L'allowlist de projet est commune aux détenteurs du Bearer runtime et ne remplace pas une identité/ACL multi-utilisateur. Garder `.env.local` en mode privé; la protection du dashboard ne constitue pas une isolation contre un logiciel malveillant exécuté avec le même compte utilisateur.
