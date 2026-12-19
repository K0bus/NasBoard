# Configuration

Tout se règle par variables d'environnement, lues au démarrage. Une valeur invalide arrête le
conteneur avec un message clair dans les logs (sans jamais afficher de secret). Une variable
vide compte comme absente.

## Services

Un service sans URL n'est ni affiché ni interrogé. Les URL sont celles vues **depuis le
conteneur NasBoard** : nom du conteneur sur un réseau Docker commun (`http://radarr:7878`), ou
adresse IP du NAS et port publié (`http://192.168.1.10:7878`).

| Variable | Rôle |
|---|---|
| `RADARR_URL`, `RADARR_API_KEY` | Radarr (API v3). Clé : *Settings > General*. Ajouter l'*URL Base* s'il y en a une (`http://radarr:7878/radarr`). |
| `SONARR_URL`, `SONARR_API_KEY` | Sonarr (API v3), idem. |
| `QBITTORRENT_URL` | WebUI de qBittorrent (API v2, versions 4.x et 5.x). Derrière Gluetun : l'adresse de Gluetun (`http://gluetun:8080`). |
| `QBITTORRENT_USERNAME`, `QBITTORRENT_PASSWORD` | Identifiants WebUI. Vides seulement si l'IP de NasBoard est dans la liste blanche de qBittorrent. |
| `JELLYFIN_URL`, `JELLYFIN_API_KEY` | Jellyfin. Clé : *Tableau de bord > Clés API*. Facultatif. |
| `SEERR_URL`, `SEERR_API_KEY` | Seerr, Overseerr ou Jellyseerr (port 5055 par défaut). Facultatif. |
| `KUMA_URL`, `KUMA_STATUS_PAGE` | Uptime Kuma 1.x et le *slug* d'une status page publiée (`public` par défaut). Sans clé. Facultatif. |

Versions testées : Radarr 7.0, Sonarr 4.0, qBittorrent 5.2, Jellyfin 12.4, Seerr 3.5,
Uptime Kuma 1.23.

Radarr ou Sonarr (au moins un) est requis pour le calcul des orphelins. Sans client torrent,
NasBoard calcule les médias orphelins mais ne dit rien des fichiers de torrents (voir
[clients torrent](CLIENTS-TORRENT.md)).

## Fichiers

| Variable | Défaut | Rôle |
|---|---|---|
| `DATA_ROOT` | `/data` | Racine du volume commun (téléchargements + médias), vue par NasBoard. |
| `MEDIA_DIRS` | `media` | Dossiers de la bibliothèque sous `DATA_ROOT`, séparés par des virgules. |
| `TORRENT_DIRS` | `torrents,lnk` | Dossiers des données de torrents, liens de cross-seed compris. |
| `PATH_MAPPINGS` | — | `distant=local,…` : réécrit les chemins renvoyés par les services quand ils ne voient pas les fichiers au même endroit que NasBoard. |
| `SCAN_INTERVAL_MINUTES` | `60` | Scan complet incrémental. `0` : seulement au démarrage et sur webhook. |
| `WEBHOOK_TOKEN` | — | Secret des webhooks Radarr/Sonarr (16 caractères minimum, ex. `openssl rand -hex 24`). Vide : webhooks désactivés. |
| `TRASH_DAYS` | `7` | Jours passés dans `DATA_ROOT/.nasboard-trash` par les fichiers supprimés. `0` : suppression immédiate. |

Exemple de `PATH_MAPPINGS` : Radarr monte la bibliothèque sur `/movies` et les téléchargements
sur `/downloads`, NasBoard voit tout sous `/data` :
`PATH_MAPPINGS=/movies=/data/media/movies,/downloads=/data/torrents`. Le préfixe le plus long
l'emporte. Si plus de 20 % des fichiers des *arr sont introuvables, le calcul des orphelins
s'arrête et le signale : c'est presque toujours une correspondance à corriger.

## Orphelins

| Variable | Défaut | Rôle |
|---|---|---|
| `KEEP_TAG` | `keep` | Tag qBittorrent qui garde un torrent orphelin : il n'est jamais proposé à la suppression (casse ignorée). Vide : désactivé. |
| `SEED_RULES` | — | Seed minimum par tracker avant qu'un torrent orphelin soit proposé à la suppression. Voir ci-dessous. |

`SEED_RULES` liste des règles séparées par `;`, chacune `tracker:ratio=R,days=J` (l'un ou
l'autre, ou les deux) :

```
SEED_RULES=c411:ratio=1,days=3; theoldschool.cc:days=7; *:days=2
```

- `tracker` est un nom d'hôte (`theoldschool.cc`, qui couvre aussi ses sous-domaines), une
  partie du nom (`c411` couvre `c411.org` et `tk.c411.tw`) ou `*` pour tous les autres.
  La première règle qui correspond l'emporte, `*` ne sert qu'en dernier recours.
- La règle est remplie dès que **l'un** des seuils est atteint (ratio **ou** durée de seed),
  comme la plupart des règles anti « hit and run ».
- Un torrent orphelin qui ne la remplit pas encore passe dans « En seed obligatoire » : il n'est
  ni compté ni supprimable, et revient tout seul dans les orphelins une fois le seuil atteint.

Les règles et la liste « Garder » (page Orphelins, réservée aux admins) s'appliquent tout de
suite, sans recalcul, et sont revérifiées juste avant chaque suppression.

## Base de données

| Variable | Défaut | Rôle |
|---|---|---|
| `BACKUP_KEEP_DAYS` | `14` | Copie de la base une fois par jour, faite à chaud ; les copies plus anciennes sont effacées (la plus récente est toujours gardée). `0` : pas de sauvegarde. |
| `BACKUP_DIR` | `backups` à côté de `DB_PATH` | Dossier des copies `nasboard-AAAAMMJJ-HHMMSS.db`. Le placer sur un autre disque protège aussi d'une panne de celui de `/config`. |

## Serveur et sécurité

| Variable | Défaut | Rôle |
|---|---|---|
| `PORT`, `HOST` | `3000`, `0.0.0.0` | Écoute HTTP. |
| `DB_PATH` | `/config/nasboard.db` (image) | Base SQLite. |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace`. |
| `TRUST_PROXY` | `loopback,linklocal,uniquelocal` | Qui peut fournir `X-Forwarded-For/-Proto/-Host` : `true`, `false` ou une liste d'adresses, de CIDR ou de noms (`uniquelocal` = réseaux privés). Mettre `false` si le port est publié sans proxy, l'adresse de votre proxy si vous la connaissez. |
| `SESSION_TTL_DAYS`, `SESSION_IDLE_DAYS` | `30`, `7` | Durée maximale d'une session et délai d'inactivité. |
| `HTTP_TIMEOUT_MS` | `10000` | Délai maximal d'un appel à un service. |
| `TORRENT_POLL_SECONDS`, `STATUS_POLL_SECONDS` | `30`, `300` | Fréquence d'interrogation du client torrent et des autres services. |
| `TZ` | — | Fuseau horaire des logs. |

`TRUST_PROXY` compte : NasBoard s'en sert pour l'adresse du client (limitation des tentatives
de connexion, journal) et pour savoir s'il est servi en HTTPS (cookie `Secure`).
