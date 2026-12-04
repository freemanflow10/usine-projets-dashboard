# L'usine des projets — Tableau de bord global

Tableau de bord de pilotage des projets, ateliers et stations de l’usine.
L’interface principale présente les indicateurs globaux, les fiches projets et
une vue de progression par atelier.

## Stack

React 19 · TypeScript strict · Vite 8 · Tailwind CSS 4 ·
`@react-three/fiber` 9 · `@react-three/drei` 10 · three · lucide-react.
Gestionnaire de paquets : **pnpm uniquement**.

## Architecture (découplée)

- `src/types/factory.ts` — contrat de données (source de vérité).
- `src/data/mockFactoryState.ts` — données initiales + coordonnées 3D (§5).
- `src/hooks/useFactoryState.ts` — accès à l'état et aux missions + polling des API.
- `src/components/dashboard/` — indicateurs globaux et liste des stations.
- `src/components/hud/` — cartes et fiches d’atelier, fiche de station.
- `src/components/scene/` — composants Three.js conservés dans le dépôt,
  non montés par le tableau de bord global.
- `server/` — exemple d'endpoint Node (hors build) : connecteurs
  Notion / RecrutMatch / Healthchecks et relais local vers le runtime.

## Développer

```bash
pnpm install
pnpm dev          # http://localhost:4176
pnpm build        # tsc -b && vite build (0 erreur TS exigée)
pnpm preview      # http://localhost:4177
```

## Mode LIVE (Lot 6)

Le dashboard démarre en **Maquette**. Pour le basculer en **En direct** :

1. Démarrer l'API : `node --env-file=.env.local server/factoryState.ts` (Node ≥ 22.6 lit le TS natif; elle écoute uniquement sur `127.0.0.1`).
2. Configurer le front avec l'URL de l'API :
   `VITE_FACTORY_API_BASE=http://localhost:8787 pnpm dev`.

Le badge passe à **En direct** dès le premier `GET /api/factory-state` réussi,
à **Hors ligne** en cas de coupure (les données retombent sur le mock sans
planter la scène). Le feu vert du quai est une simulation en mémoire, sans effet
sur la production. Le serveur écoute sur `127.0.0.1`; son contrôle `Origin`
réduit les requêtes navigateur cross-site mais n'authentifie aucun processus.

### Missions du runner (local uniquement)

La liste des missions passe par le serveur Node local. Le navigateur n'appelle
jamais directement le runtime et ne reçoit pas son jeton. L'API runtime reste
désactivée par défaut; quand elle est activée, configure les mêmes jeton et
projets autorisés côté runtime, puis côté serveur du cockpit :

- `AGENT_RUNTIME_COCKPIT_READ_ENABLED=true`, un jeton aléatoire et
  `AGENT_RUNTIME_COCKPIT_PROJECT_IDS` dans l'environnement du runtime.
- `FACTORY_MISSIONS_READ_ENABLED=true`, le même jeton,
  `FACTORY_MISSIONS_ALLOWED_ORIGINS` avec les origines localhost exactes,
  `FACTORY_MISSIONS_LOGIN_PASSWORD` avec un secret aléatoire d'au moins 32
  octets, et `FACTORY_HOST=127.0.0.1` dans l'environnement du serveur.

Le panneau demande ce secret avant la première lecture. Le serveur échange ce
secret contre un cookie de session `HttpOnly`, `Secure`, `SameSite=Strict`, limité
à l'hôte; la session expire après 30 minutes. Le mot de passe n'est jamais
préfixé par `VITE_` ni envoyé au runtime; le formulaire est vidé après l'envoi.
L'en-tête `Origin` sert au contrôle CORS/CSRF et ne constitue pas une
authentification.

Garder `.env.local` privé (`chmod 600 .env.local`) : il contient le secret du
runtime et celui de connexion locale au cockpit.

Ouvrir le dashboard avec le même nom d'hôte `localhost` que l'API, par exemple
`http://localhost:4176`. L'API du cockpit reste liée à `127.0.0.1`; l'URL
`localhost` ci-dessus garde l'application et l'API dans le même site pour le
cookie strict.

Le relais ne renvoie que titre, projet, rôle, état, fournisseur, nombre de
tentatives, niveau de revue et date de mise à jour. Il ne transmet ni prompt,
résultat, message d'erreur, session, usage ou chemin local. La publication
statique GitHub Pages reste en mode maquette; ne configure pas
`VITE_FACTORY_API_BASE` avec l'URL d'un service public pour exposer les missions.

Fichier modèle : `.env.example` (copier vers `.env.local`).

## Déploiement

`pnpm build` avec `base: './'` puis publication du dossier `dist/`
sur GitHub Pages (voir la branche `gh-pages`).

## Modèles 3D `.glb`

Les modèles sont unitaires et se placent dans `public/models/`. Le chargeur
les partage par URL avec `useGLTF` et conserve un fallback procédural tant
qu'un fichier manque ou ne se charge pas.

| Fichier | Usage | Budget maximal |
| --- | --- | ---: |
| `robot-arm.glb` | Bras Codex, Gemini et DeepSeek | 300 Ko |
| `control-booth.glb` | Cabine vitrée du bureau | 300 Ko |
| `silo.glb` | Futures cuves d'acquisition réutilisables | 200 Ko |
| `server-rack.glb` | Racks de la salle des machines | 200 Ko |
| `truck.glb` | Camion du quai | 300 Ko |
| `cardboard-box.glb` | Cartons des tapis et des bouchons | 100 Ko |

Garder l'ensemble de l'usine sous **2 Mo** et les textures à **512 × 512 px**
maximum. Avant d'ajouter un modèle, générer le composant TypeScript et la
copie optimisée avec `gltfjsx` :

```bash
pnpm dlx gltfjsx public/models/<nom>.glb --types --transform --resolution 512 --output src/components/scene/<Nom>.tsx
```

`--transform` produit une copie `-transformed.glb` avec compression Draco,
textures WebP redimensionnées et géométries dédupliquées. Après contrôle de
taille, remplacer le fichier source par cette copie en conservant le nom
canonique attendu par le chargeur (par exemple `robot-arm.glb`). Garder le
fichier TypeScript généré pour accéder à une structure de nœuds typée si le
modèle a besoin d'un comportement dédié. Le composant généré référence
initialement la copie `-transformed.glb`; si cette copie est renommée en nom
canonique, ajuster aussi son appel `useGLTF` si le composant généré est utilisé.

Les origines des modèles doivent être alignées sur l'origine de leur station;
les bras, camions et cabines doivent garder l'échelle des fallbacks procéduraux.
Le chargeur surcharge la couleur du bras par `station.color` et active les
ombres sur les meshes. `silo.glb` est réservé aux futures stations d'acquisition
qui ne font pas encore partie du contrat `FactoryState`.
