# NasBoard

Tableau de bord léger pour un serveur multimédia maison (Unraid, Synology, TrueNAS, Linux) :
état de Radarr, Sonarr, qBittorrent, Jellyfin, Seerr et Uptime Kuma, page d'accueil des apps du
NAS, conteneurs Docker par stack compose (via Arcane), et surtout **détection des torrents et fichiers orphelins** (par inode, hardlinks et
cross-seed compris), avec suppression manuelle, prévisualisée et journalisée.

- Une image Docker (`ghcr.io/k0bus/nasboard`, amd64/arm64), ~50 Mo de mémoire, SQLite intégré.
- Comptes locaux (administrateur, lecteur) ; compatible avec un proxy authentifiant.
- Lecture seule par défaut : rien n'est jamais supprimé sans aperçu et confirmation.

## Installation

```bash
curl -O https://raw.githubusercontent.com/K0bus/NasBoard/main/compose.yaml
# adapter chemins et utilisateur, puis :
docker compose up -d
docker exec -it nasboard node dist/cli.js user:create admin
# enfin, dans l'interface : Administration › Connecteurs (adresses et clés des services)
```

- [Guide d'installation](docs/INSTALLATION.md) : arborescence et hardlinks, Unraid, Synology,
  TrueNAS, reverse proxy, webhooks, mises à jour.
- [Configuration](docs/CONFIGURATION.md) : variables de démarrage et page Administration
  (connecteurs, dossiers, règles, secrets chiffrés).
- [Clients torrent](docs/CLIENTS-TORRENT.md) : qBittorrent, fonctionnement sans client, écrire un
  adaptateur.

## Développement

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
URL `http://nasboard:3000/webhooks/radarr?token=<jeton>` (ou `/sonarr`) ; le jeton se génère
dans *Administration › Général*.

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

En tête, quelques chiffres résument l'état du NAS à partir de ce que NasBoard sait déjà. La section
**À venir** annonce les prochaines sorties de Radarr et Sonarr (éléments surveillés seulement ;
30 jours sur `/upcoming`), dans le fuseau du conteneur (`TZ`).

**Ajouts récents** liste ce que Radarr et Sonarr viennent d'importer (14 jours sur `/recent`) ; le
remplacement d'un fichier par une meilleure version compte aussi comme un ajout. `Ctrl + K` ouvre
partout une recherche rapide d'apps et de pages.

Les administrateurs gèrent le catalogue sur **Gérer les apps** : ajout, modification, ordre,
apps réservées aux administrateurs, création depuis les moniteurs Kuma, import et export JSON
(le réglage `applications` de Kboard est accepté). Seules les adresses `http(s)` sont admises.

Le tableau de bord des services (*arr, qBittorrent, Jellyfin, index) est passé sur `/services`.

## Conteneurs

La page **Conteneurs** (administrateurs, connecteur Arcane requis) montre tous les conteneurs
Docker, groupés par stack compose : état (en marche, sain ou malade, redémarre en boucle, arrêté
avec son code de sortie), depuis quand, image, mise à jour disponible selon Arcane, et l'adresse
publique tirée de la règle du routeur Traefik (`Host`, `PathPrefix`). Les stacks à regarder
passent en tête, dépliées ; un filtre et un choix « à regarder / mises à jour » aident à s'y
retrouver. Arcane est interrogé au plus toutes les 20 s, la page se rafraîchit toutes les 30 s.

- Un conteneur sorti avec le code 0 (tâche d'init) est « terminé », pas en panne.
- *Hors Arcane* : conteneurs avec un label compose dont Arcane ne connaît pas le projet (reste
  d'une ancienne stack ?). *Hors compose* : conteneurs sans label (templates Unraid…).
- Lecture seule : redémarrer, mettre à jour ou redéployer se fait dans Arcane. Des réponses
  d'Arcane, NasBoard ne garde que le nom, l'image, l'état et l'adresse Traefik : ni labels, ni
  variables d'environnement, ni montages n'atteignent le navigateur.

## Activité

La page **Activité** montre les torrents en cours, les lectures Jellyfin et, en tête, ce qui
**coince** : imports que Radarr ou Sonarr n'arrivent pas à terminer (avec leur raison), torrents
en erreur, aux fichiers manquants ou sans données depuis 24 h (réglable). Lecture seule.

## Historique du stockage

Depuis **Services**, l'historique trace le disque, les médias, les torrents seuls et les
orphelins (un relevé par heure sur 31 jours, puis un par jour, gardés trois ans). Il estime quand
le disque sera plein d'après les 30 derniers jours, dès trois jours de relevés. Export CSV.

## Peu regardés

Depuis **Services** (administrateurs, connecteur Jellyfin requis) : les films et séries que
personne n'a lus ni complétés depuis 3 mois, 6 mois, 1 an ou 2 ans, du plus gros au plus petit.
Une série compte en entier. Une lecture commencée compte, quel que soit le compte ; si un compte
est illisible, la page affiche une erreur plutôt qu'une liste fausse. Lecture seule : supprimer se
fait dans Radarr ou Sonarr. La médiathèque est relue au plus tous les quarts d'heure.

## Alertes

NasBoard peut prévenir par **ntfy**, **Gotify** ou **Discord** : service injoignable, conteneur
en erreur, disque presque plein, tâche en échec, téléchargement coincé, trop d'orphelins. Une
alerte informe et ne déclenche jamais d'action. Voir
[Configuration](docs/CONFIGURATION.md#alertes).

## Suppressions

Réservées aux administrateurs, jamais automatiques. Sur la page **Orphelins**, cochez des
torrents orphelins, des fichiers médias orphelins ou des dossiers de fichiers sans torrent, puis
**Préparer la suppression** :

1. **Aperçu** : éléments, avertissements (cross-seed qui garde les données, copie dans
   `data/media`, fichiers hors index) et espace libéré estimé, calculé par inode sur toute la
   sélection, pour les deux modes : torrent **avec ses données** (défaut) ou torrent seul.
2. **Confirmation** : taper `SUPPRIMER`. L'aperçu expire après 15 minutes et ne s'exécute
   qu'une fois.
3. **Revérification** : NasBoard rescanne les fichiers concernés et recalcule les orphelins ;
   ce qui n'est plus orphelin (réimporté entre-temps, service injoignable…) est ignoré. Un
   fichier modifié depuis le scan, un chemin hors des dossiers médias/torrents ou un dossier
   parent en lien symbolique sont refusés.
4. **Exécution** : les torrents sont retirés par qBittorrent (qui supprime lui-même ses
   données, définitivement) ; les fichiers sont déplacés dans `DATA_ROOT/.nasboard-trash`,
   restaurables depuis la page **Suppressions** et purgés après 7 jours par défaut
   (réglable dans l'administration, `0` = suppression immédiate). Les dossiers vidés sont retirés.
5. **Journal** : qui, quand, chaque élément et son résultat (page **Suppressions**).

Supprimer des torrents ne demande aucun droit d'écriture à NasBoard. Supprimer des fichiers
demande de monter `/data` en lecture-écriture ; tant qu'il est en `:ro`, ces cases sont grisées.

## Comptes et rôles

Comptes locaux, éventuellement derrière un proxy authentifiant (Authentik, Authelia…) :

- **Administrateur** : lance scans et calculs, gère les apps, les comptes (page
  *Administration*) et les suppressions.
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
  `Secure` derrière HTTPS ; 30 jours maximum, 7 jours d'inactivité (réglables) ;
- clés API et mots de passe des services chiffrés en base (AES-256-GCM, clé hors de la base),
  jamais renvoyés au navigateur ;
- toute requête qui modifie quelque chose doit venir du site lui-même (en-tête `Origin`) ;
- après 5 échecs de connexion par adresse ou par compte, délai croissant (jusqu'à 15 min) ;
- journal des connexions et des changements de comptes, visible par les administrateurs ;
- en-têtes CSP, `X-Frame-Options`, `nosniff`.

## Images

`ghcr.io/k0bus/nasboard`, amd64 et arm64 : `latest` et `X.Y.Z` / `X.Y` pour les versions
publiées, `main` pour la branche principale, `sha-…` pour chaque commit. Voir
[CHANGELOG.md](CHANGELOG.md).

## Architecture

```
src/
  config.ts            variables d'env validées (zod)
  app.ts, server.ts    Fastify
  db/                  SQLite (node:sqlite) + migrations SQL
  connectors/          un adaptateur par service (interfaces MediaManager, TorrentClient…)
  activity/            téléchargements, lectures, éléments bloqués
  alerts/              règles, suivi et envoi des alertes
  library/             titres peu regardés (Jellyfin)
  metrics/             format Prometheus
  recent/              derniers imports
  summary/             résumé hebdomadaire
  upcoming/            prochaines sorties, par jour
  history/             relevés de stockage, prévision, courbes
  services/            registre des connecteurs, interrogation périodique
  routes/, views/      pages rendues côté serveur (TSX @kitajs/html) + htmx
```
