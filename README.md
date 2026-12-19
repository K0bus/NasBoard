# NasBoard

Tableau de bord léger pour un homelab (Unraid en priorité) : état de Radarr, Sonarr, qBittorrent,
Jellyfin, Seerr et Uptime Kuma, puis détection des fichiers et torrents orphelins.

> État : **étapes 1 à 7** de la spécification (connecteurs en lecture seule, index des fichiers,
> calcul des orphelins, comptes et rôles, page d'accueil).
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

## Index des fichiers

NasBoard tient dans SQLite un index de chaque fichier de `DATA_ROOT` : chemin, zone (`media`,
`torrents`), inode, nombre de liens, taille, mtime. Les inodes sont stockés en texte (sur Unraid,
shfs dépasse 2^53).

- **Scan complet incrémental** toutes les `SCAN_INTERVAL_MINUTES` (60 par défaut) et au démarrage
  si le dernier est trop ancien : tout est relu (`lstat`), seules les différences sont écrites.
  Pas d'inotify, peu fiable sur les montages FUSE ou réseau.
- **Rescan ciblé** à chaque webhook Radarr/Sonarr : dossier du film ou de la série, contenu du
  torrent (`downloadId`), puis les autres chemins qui partagent un inode avec un fichier modifié,
  pour garder le nombre de hardlinks juste des deux côtés.
- Sécurités : un dossier illisible ne supprime pas ses entrées ; un `DATA_ROOT` vide ou absent
  (volume non monté) annule le scan au lieu de vider l'index.

### Webhooks Radarr / Sonarr

Dans *Settings > Connect > + > Webhook* : déclencheurs *On File Import*, *On File Upgrade*,
*On Rename*, *On Movie/Series Delete*, *On Movie/Episode File Delete* ; méthode `POST` ;
URL `http://nasboard:3000/webhooks/radarr?token=<WEBHOOK_TOKEN>` (ou `/sonarr`).

## Orphelins

Recalculés après chaque scan (et sur demande, page **Orphelins**), en comparant l'index aux
fichiers référencés par Radarr/Sonarr et aux fichiers des torrents qBittorrent. Tout se fait
**par inode** : un hardlink ou une copie cross-seed de `lnk` compte comme le fichier lui-même.

| Classement | Règle |
|---|---|
| Torrent lié | un de ses fichiers est référencé (par chemin ou par inode) |
| Torrent en attente | téléchargement incomplet, ou encore dans la file d'un *arr |
| Torrent orphelin | aucun fichier référencé ; « hors *arr » si sa catégorie n'est pas celle d'un *arr |
| Média orphelin | dans `media`, non référencé, sans inode commun avec un fichier de torrent |
| Média protégé | non référencé mais ses données sont encore celles d'un torrent : jamais orphelin |
| Fichier sans torrent | dans `torrents`/`lnk`, ni dans qBittorrent ni référencé |

Les sous-titres, `.nfo` et images rangés dans le dossier d'un film ou d'une série référencés sont
rattachés à celui-ci. La colonne « Libérable » indique l'espace réellement rendu en supprimant
un torrent et ses données : 0 tant qu'un cross-seed ou un fichier média garde le même inode.

Garde-fous : le calcul échoue (et le rapport précédent reste affiché) si un service ne répond
pas, si Radarr ou Sonarr ne renvoie aucun fichier, si plus de 20 % de leurs fichiers sont
absents de l'index (correspondance de chemins à revoir) ou avant le premier scan complet.

## Page d'accueil

La page d'accueil liste les apps du NAS par catégorie, avec pour chacune l'état, l'uptime sur
24 h, le temps de réponse et les dernières pulsations d'Uptime Kuma (status page publique,
interrogée au plus toutes les 30 s). Une app est reliée au moniteur Kuma de même nom, ou à
celui choisi dans sa fiche ; les moniteurs sans app restent affichés à part.

Les administrateurs gèrent le catalogue sur **Gérer les apps** : ajout, modification, ordre,
apps réservées aux administrateurs, création depuis les moniteurs Kuma, import et export JSON
(le réglage `applications` de Kboard est accepté). Seules les adresses `http(s)` sont admises.

Le tableau de bord des services (*arr, qBittorrent, Jellyfin, index) est passé sur `/services`.

## Comptes et rôles

Comptes locaux, en plus d'Authentik placé devant par Traefik :

- **Administrateur** : lance scans et calculs, gère les comptes (page *Utilisateurs*), et plus
  tard les suppressions.
- **Lecteur** : consulte tout, ne déclenche rien.

Créer le premier administrateur (le mot de passe est demandé sans écho) :

```bash
docker exec -it nasboard node dist/cli.js user:create <nom>
```

Autres commandes : `user:list`, `user:password <nom>` (mot de passe oublié),
`user:enable <nom>`, `user:create <nom> --role viewer`.

Sécurité :
- mots de passe en argon2id (natif Node, sans module compilé), 10 caractères minimum ;
- sessions en base, dont seul le SHA-256 du jeton est stocké ; cookie `HttpOnly`, `SameSite=Lax`,
  `Secure` derrière HTTPS ; 30 jours maximum, 7 jours d'inactivité
  (`SESSION_TTL_DAYS`, `SESSION_IDLE_DAYS`) ;
- toute requête qui modifie quelque chose doit venir du site lui-même (en-tête `Origin`) ;
- après 5 échecs de connexion par adresse ou par compte, délai croissant (jusqu'à 15 min) ;
- journal des connexions et des changements de comptes, visible par les administrateurs ;
- en-têtes CSP, `X-Frame-Options`, `nosniff`.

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
