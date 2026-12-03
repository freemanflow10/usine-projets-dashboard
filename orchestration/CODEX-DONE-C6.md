# C6 — Accès de lecture au cockpit

Date : 3 décembre 2026

## État du lot

La revue de sécurité initiale a révélé que le proxy utilisait `Origin` comme autorisation : un client non navigateur pouvait forger cet en-tête et lire les missions. Le test existant le faisait déjà. Le contrôle `Origin` est maintenant limité au rôle CORS/CSRF; la lecture exige une authentification serveur.

Le dashboard demande un secret local aléatoire (32 à 256 octets). Le serveur vérifie le secret en temps constant et délivre une session opaque de 30 minutes dans un cookie host-only `Secure; HttpOnly; SameSite=Strict`. Le jeton Bearer runtime reste côté serveur. Les sessions expirées ou déconnectées vident les missions du navigateur. Les interfaces restent locales; GitHub Pages conserve la maquette.

## Vérifications récentes

- Cockpit, correctif `c71aa9fa2835db1a3a317a9939c152d557aea5f6`, basé sur `e7e85585fa7f0227f0e7a6cf85e8ba79541985e4` : `pnpm test:server` 3/3, `pnpm run lint`, `pnpm run build` et `git diff --check` réussis.
- Runtime, SHA `3823dfb188330d300dab03ec257a7793c4aaa1b6` : `pnpm run build` réussi; `pnpm test` 685 réussis, 52 ignorés sur 737; API cockpit 11/11; filtre SQLite avant curseur 1/1.
- Reçus et sorties utiles : [C6-VERIFICATION-2026-12-03.md](evidence/C6-VERIFICATION-2026-12-03.md). L’empreinte SHA-256 du patch source testé y est consignée.
- Preuve navigateur locale automatisée le 2026-12-03 : runner Chrome/CDP vérifie écran non authentifié, login, réponse 200 et mission synthétique, attributs du cookie via l'API DevTools, envoi du cookie après rechargement, destinations loopback et fermeture des ports. Vite reçoit un `envDir` vide et un cache temporaires pour exclure `.env.local`. Runner : [run-c6-browser-proof.mjs](evidence/run-c6-browser-proof.mjs); runtime mock : [c6-runtime-mock.mjs](evidence/c6-runtime-mock.mjs); résultats dans le reçu.
- Fraîcheur C6 : la date `generatedAt` de la réponse catalogue est affichée; lors d'une réponse indisponible, le dernier snapshot reste marqué potentiellement périmé, puis se rafraîchit au retour de la source. Le statut `retrying` et le compteur sont visibles. La preuve navigateur synthétique couvre aussi l'indisponibilité 503 et le retour en ligne.
- Limite de contrat : C4 v1 et la projection C6 ne fournissent pas d'URL/référence de preuve autorisée; aucune navigation projet → preuve n'est fabriquée. Les détails d'événement `task.interrupted` ne sont pas projetés par l'API C6 actuelle. Voir le reçu pour la dépendance C4 versionnée requise.

## État de publication

Le correctif est local et attend une nouvelle revue indépendante. Aucun push, PR ni déploiement n’a été effectué. Garder `.env.local` en mode privé; la protection du dashboard ne constitue pas une isolation contre un logiciel malveillant exécuté avec le même compte utilisateur.
