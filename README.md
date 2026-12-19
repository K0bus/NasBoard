# NasBoard

Tableau de bord léger pour un homelab (Unraid en priorité) : état de Radarr, Sonarr, qBittorrent,
Jellyfin, Seerr et Uptime Kuma, puis détection des fichiers et torrents orphelins.

> État : **étapes 1 à 3** de la spécification (squelette et connecteurs en lecture seule).
> Pas encore d'authentification intégrée : à placer **derrière un proxy authentifiant**
> (Authentik, Authelia…) et sans publier le port sur l'hôte.

## Démarrage local

```bash
pnpm install
cp .env.example .env   # puis renseigner les URL et clés API
pnpm dev               # http://localhost:3000
pnpm smoke             # appelle chaque service configuré, en lecture seule
```

Depuis un poste du LAN, utiliser les ports publiés par le NAS (ex. `http://192.168.1.2:7878`).
Les services sans port publié (Seerr, Uptime Kuma) ne sont joignables que depuis le réseau Docker.

## Commandes

| Commande | Rôle |
|---|---|
| `pnpm dev` | serveur avec rechargement |
| `pnpm test` | tests unitaires (réponses d'API enregistrées) |
| `pnpm lint` / `pnpm format` | Biome |
| `pnpm typecheck` | TypeScript |
| `pnpm build && pnpm start` | build de production |
| `pnpm smoke` | test contre les vraies instances |

## Configuration

Tout passe par des variables d'environnement, voir [`.env.example`](.env.example).
Un service dont l'URL est vide n'est pas affiché. Les clés API restent côté serveur et ne sont
jamais renvoyées au navigateur.

`DATA_ROOT` doit pointer sur **un seul volume** contenant à la fois les téléchargements et les
médias, pour que les hardlinks soient visibles. Si les services voient les fichiers sous un autre
chemin que NasBoard, utiliser `PATH_MAPPINGS=/chemin/distant=/chemin/local`.

## Déploiement

Image multi-architecture : `ghcr.io/k0bus/nasboard` (tags `main`, `sha-…`, versions).
Exemple de stack : [`compose.yaml`](compose.yaml) (réseaux `media-network` et `proxy`,
`/data` monté en lecture seule, base SQLite dans `/config`).

## Architecture

```
src/
  config.ts            variables d'env validées (zod)
  app.ts, server.ts    Fastify
  db/                  SQLite (node:sqlite) + migrations SQL
  connectors/          un adaptateur par service (interfaces MediaManager, TorrentClient…)
  services/            registre des connecteurs, interrogation périodique
  routes/, views/      pages rendues côté serveur (TSX @kitajs/html) + htmx
```
