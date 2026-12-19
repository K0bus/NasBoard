# Installation

NasBoard est une image Docker unique (`ghcr.io/k0bus/nasboard`, amd64 et arm64, ~50 Mo de
mémoire), sans base externe : tout tient dans un fichier SQLite sous `/config`.

## 1. Vérifier l'arborescence

NasBoard repère les orphelins **par inode** : il doit voir les téléchargements et la bibliothèque
dans **un seul volume**, comme vos *arr quand ils font des hardlinks. Disposition attendue
(celle des guides TRaSH) :

```
/chemin/data
├── torrents/   (ou downloads/) données des torrents, par catégorie
├── media/      bibliothèque gérée par Radarr et Sonarr
└── lnk/        facultatif : liens de cross-seed
```

Vérifier que les hardlinks existent vraiment, sur le NAS :

```bash
stat -c '%h %i %n' /chemin/data/media/movies/*/*.mkv | head
```

Un premier nombre à `2` ou plus signifie qu'un fichier de `torrents` partage ce fichier : c'est le
cas normal. Avec des copies au lieu de hardlinks, NasBoard fonctionne mais tous les torrents
importés paraîtront orphelins : corrigez d'abord l'import des *arr (*Use Hardlinks instead of
Copy*, un seul volume).

Si vos dossiers portent d'autres noms, réglez `MEDIA_DIRS` et `TORRENT_DIRS`
([configuration](CONFIGURATION.md)).

## 2. Démarrer le conteneur

Partir de [`compose.yaml`](../compose.yaml) :

1. **Utilisateur** : le même que vos *arr (`user: "PUID:PGID"`). Créer le dossier de config à son
   nom : `mkdir config && chown 99:100 config`.
2. **Volumes** : `/config` (base), et votre dossier `data` monté sur `/data`, **au même chemin
   que dans les *arr** si possible ; sinon, des correspondances de chemins (administration).
3. **Réseau** : rejoindre le réseau Docker des *arr et du client torrent pour les joindre par
   leur nom (`http://radarr:7878`), ou utiliser l'IP du NAS et les ports publiés.
4. **Services et clés API** : rien à mettre dans le compose. Ils se règlent dans l'interface,
   menu *Administration*, après la création du premier compte (étape 3).

```bash
docker compose up -d
docker logs nasboard          # « Server listening », puis le premier scan des fichiers
```

## 3. Créer le premier administrateur

Le mot de passe (10 caractères minimum) est demandé sans écho :

```bash
docker exec -it nasboard node dist/cli.js user:create admin
```

Ensuite, dans l'interface, menu **Administration** :

- **Connecteurs** : adresse et clé de Radarr, Sonarr, qBittorrent, Jellyfin, Seerr et Uptime
  Kuma, avec un bouton « Tester » ;
- **Général** : dossiers de la médiathèque et des torrents sous `/data`, correspondances de
  chemins, intervalles ;
- **Utilisateurs** : les autres comptes (administrateur ou lecteur).

Mot de passe perdu : `docker exec -it nasboard node dist/cli.js user:password admin`.

## 4. Exposer l'interface

NasBoard a ses propres comptes, mais doit être servi en **HTTPS** dès qu'il sort du réseau
local, et de préférence derrière un proxy authentifiant (Authentik, Authelia…).

- **Derrière un reverse proxy** (Traefik, Caddy, Nginx Proxy Manager, SWAG) : cibler le port
  `3000`, ne pas publier le port sur l'hôte. Les en-têtes `X-Forwarded-*` sont acceptés depuis
  les réseaux privés (`TRUST_PROXY`) : le proxy y est presque toujours.
- **Sur le réseau local seulement** : publier `3000:3000` et mettre `TRUST_PROXY=false`.

Le proxy doit transmettre l'en-tête `Host` d'origine : NasBoard refuse toute requête qui
modifie quelque chose si son `Origin` ne correspond pas au site.

## 5. Brancher les webhooks (facultatif)

Sans webhook, NasBoard voit les changements au scan suivant (toutes les 60 minutes). Avec, il
rescane aussitôt ce qu'un import, un renommage ou une suppression a touché.

1. *Administration › Général › Webhooks* : « Générer » crée un jeton et affiche l'URL ;
   enregistrer.
2. Radarr et Sonarr, *Settings > Connect > + > Webhook* : URL
   `http://nasboard:3000/webhooks/radarr?token=<jeton>` (ou `/sonarr`), méthode `POST`,
   déclencheurs *On File Import*, *On File Upgrade*, *On Rename*, *On Movie/Series Delete*,
   *On Movie/Episode File Delete*. Le bouton *Test* doit répondre en vert.

## 6. Autoriser les suppressions de fichiers (facultatif)

Supprimer un **torrent** (avec ou sans ses données) passe par le client torrent : aucun droit
d'écriture n'est nécessaire à NasBoard, `/data` peut rester en `:ro`. C'est en revanche le
**client torrent** qui doit pouvoir écrire dans les dossiers de ses téléchargements : sinon il
retire le torrent mais laisse ses fichiers, sans le signaler. NasBoard vérifie et l'indique
alors en échec dans le journal ; les fichiers restants passent en « fichiers sans torrent ».

Supprimer des **fichiers** (médias orphelins, fichiers de torrents sans torrent) demande `/data`
en lecture-écriture, et que l'utilisateur du conteneur puisse écrire dans les **dossiers** qui
les contiennent. Vérifier :

```bash
docker exec nasboard sh -c 'test -w "/data/media/movies" && echo ok'
```

Si vos dossiers appartiennent à un autre utilisateur, lui ajouter le groupe
(`group_add: ["1000"]`) et donner l'écriture au groupe (`chmod g+w`). Un dossier où NasBoard ne
peut pas écrire est simplement refusé, et noté au journal.

## Notes par NAS

**Unraid** : utilisateur `99:100` (comme les conteneurs linuxserver et binhex), données sous
`/mnt/user/data`, config sous `/mnt/user/appdata/nasboard`. Sur les partages utilisateur (shfs),
les inodes dépassent 2^53 : NasBoard les gère. Monter `/mnt/user/data`, et non un disque
`/mnt/diskN`, pour voir toute la bibliothèque.

**Synology DSM** (*Container Manager > Projet*) : coller le compose ; l'utilisateur est souvent
`1026:100` (`id <utilisateur>` en SSH). Données typiques sous `/volume1/data`. Les dossiers
partagés Synology utilisent des ACL : vérifier l'écriture avec la commande ci-dessus avant
d'autoriser les suppressions.

**TrueNAS SCALE** : application *Custom App* ou compose via Dockge/Portainer. L'utilisateur
`apps` est `568:568`. Les données doivent être dans **un même dataset** : deux datasets sont
deux systèmes de fichiers, sans hardlink possible entre eux.

**OpenMediaVault, Debian, Ubuntu** : plugin compose ou `docker compose`, utilisateur
généralement `1000:1000`. Même règle : `torrents` et `media` sur le même système de fichiers.

**Montage réseau (NFS/SMB)** : possible pour la lecture, mais les inodes doivent être stables
(NFS : oui ; SMB : souvent non). Pas d'inotify : NasBoard scanne à intervalle régulier.

## Mettre à jour, sauvegarder, désinstaller

- **Mise à jour** : `docker compose pull && docker compose up -d`. Les migrations de la base
  s'appliquent au démarrage. Épingler une version (`NASBOARD_TAG=2.0`) évite les surprises. Passage de la 1.x à la 2.0 :
  voir [Configuration](CONFIGURATION.md#mise-à-jour-depuis-la-1x).
- **Sauvegarde** : NasBoard copie sa base chaque jour dans `/config/backups` (14 jours par
  défaut, réglable dans *Administration › Général*). Sauvegardez aussi `/config/secret.key` :
  sans elle, les clés API enregistrées sont à ressaisir. La dernière date est affichée aux admins sur la page
  Services. Pour restaurer : conteneur arrêté, remplacer `nasboard.db` par une copie et
  supprimer `nasboard.db-wal`/`-shm`. Tout le reste se reconstruit (index, orphelins).
- **Corbeille** : `DATA_ROOT/.nasboard-trash` se vide seule après le délai réglé dans l'administration (7 jours par défaut) ; elle peut
  être supprimée à la main.
- **Désinstaller** : supprimer le conteneur, `/config` et, s'il existe,
  `DATA_ROOT/.nasboard-trash`. NasBoard ne modifie rien d'autre.

## Dépannage

| Symptôme | Cause probable |
|---|---|
| Carte d'un service en erreur « HTTP 401 » | Clé API ou identifiants faux. |
| « fetch failed » / délai dépassé | URL injoignable depuis le conteneur : réseau Docker, nom ou port. |
| Calcul des orphelins : « fichiers absents de l'index (correspondances de chemins…) » | Les *arr voient les fichiers sous un autre chemin : *Administration › Général*. |
| Connecteur « secret illisible » | La clé maître a changé (`secret.key` perdu, `NASBOARD_SECRET_KEY` modifiée) : ressaisir la clé du service. |
| Tous les torrents orphelins | Copies au lieu de hardlinks, ou deux systèmes de fichiers. |
| `cross-origin request refused` (403) en enregistrant un formulaire | Le proxy ne transmet pas le `Host` d'origine. |
| Connexion qui ne tient pas en HTTP | Cookie `Secure` : servir en HTTPS, ou vérifier `TRUST_PROXY`. |
| Cases « fichiers » grisées sur la page Orphelins | `/data` en lecture seule. |
