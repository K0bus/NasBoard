# Configuration

Depuis la version 2.0, NasBoard se configure en deux endroits :

- **Variables d'environnement** : seulement ce qui dépend du conteneur et de ses volumes (port,
  base, dossier des données). Elles sont lues au démarrage.
- **Administration** (menu *Administration*, réservé aux admins) : tout le reste. Cela comprend
  les connecteurs et leurs clés, les intervalles, les dossiers indexés, les règles des
  orphelins, les sessions, la corbeille, les sauvegardes et le jeton des webhooks. Chaque
  changement s'applique immédiatement, sans redémarrage, et il est noté au journal.

## Variables d'environnement

| Variable | Défaut | Rôle |
|---|---|---|
| `PORT`, `HOST` | `3000`, `0.0.0.0` | Écoute HTTP. |
| `DB_PATH` | `/config/nasboard.db` (image) | Base SQLite : comptes, réglages, journal, index. |
| `DATA_ROOT` | `/data` | Racine du volume commun (téléchargements + médias), vue par NasBoard. |
| `BACKUP_DIR` | `backups` à côté de `DB_PATH` | Dossier des sauvegardes de la base. Le placer sur un autre disque protège aussi d'une panne de celui de `/config`. |
| `NASBOARD_SECRET_KEY` | fichier `secret.key` | Clé qui chiffre les secrets en base. Voir plus bas. |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace`. |
| `TRUST_PROXY` | `loopback,linklocal,uniquelocal` | Qui peut fournir `X-Forwarded-For/-Proto/-Host` : `true`, `false`, ou une liste d'adresses, de CIDR ou de noms (`uniquelocal` désigne les réseaux privés). Mettre `false` si le port est publié sans proxy. Mettre l'adresse de votre proxy si vous la connaissez. |
| `TZ` | — | Fuseau horaire des logs et des prochaines sorties (`Europe/Paris`). |

Une valeur invalide arrête le conteneur avec un message clair dans les logs. Ce message
n'affiche jamais de secret.

`TRUST_PROXY` est important : NasBoard l'utilise pour connaître l'adresse du client
(limitation des tentatives de connexion, journal). Il l'utilise aussi pour savoir s'il est
servi en HTTPS, ce qui active le cookie `Secure`.

### Secrets et clé maître

Les clés API, le mot de passe qBittorrent, les jetons des webhooks et des métriques et le secret des alertes sont chiffrés en base
(AES-256-GCM). Ni une copie de la base ni une sauvegarde ne les révèle sans la clé maître.
L'interface ne les réaffiche jamais.

- **Par défaut**, la clé est créée au premier démarrage dans `secret.key`, à côté de la base
  (`/config/secret.key`, lisible par le seul propriétaire). Sauvegardez-la avec `/config`.
- **Variante** : `NASBOARD_SECRET_KEY`, soit 64 caractères hexadécimaux
  (`openssl rand -hex 32`), soit une phrase de 32 caractères minimum. Elle prime sur le
  fichier.
- **Clé perdue ou changée** : NasBoard démarre quand même. Les connecteurs concernés indiquent
  « secret illisible » dans *Administration › Connecteurs* : saisissez leurs clés à nouveau.

## Administration

### Général

- **Index des fichiers** : intervalle du scan complet (`0` : seulement au démarrage et sur
  webhook). On y règle aussi les dossiers de la médiathèque et ceux des torrents, sous
  `DATA_ROOT` ; les dossiers de liens de cross-seed vont avec les torrents. Changer les dossiers
  relance un scan complet.
- **Services** : fréquence d'interrogation du client torrent (30 s) et des autres services
  (5 min), ainsi que le délai maximal d'un appel (10 s).
- **Correspondances de chemins** : `distant=local, …`. Elles réécrivent les chemins renvoyés par
  les services quand ceux-ci ne voient pas les fichiers au même endroit que NasBoard. Exemple :
  Radarr monte la bibliothèque sur `/movies` et les téléchargements sur `/downloads`, alors que
  NasBoard voit tout sous `/data`. On écrit alors
  `/movies=/data/media/movies, /downloads=/data/torrents`. Le préfixe le plus long l'emporte.
  Si plus de 20 % des fichiers des *arr sont introuvables, le calcul des orphelins s'arrête et
  le signale : il y a presque toujours une correspondance à corriger.
- **Sessions** : durée maximale (30 j) et délai d'inactivité (7 j).
- **Conservation** :
  - Corbeille : jours passés dans `DATA_ROOT/.nasboard-trash` par les fichiers supprimés
    (7 j ; `0` : suppression immédiate).
  - Sauvegardes : une copie de la base par jour, conservée 14 jours (`0` : désactivées).
- **Webhooks Radarr / Sonarr** : jeton de 16 caractères minimum. Le bouton « Générer » le crée
  dans le navigateur et affiche l'URL à coller dans les *arr. Sans jeton, les webhooks sont
  désactivés.

- **Métriques Prometheus** : jeton de 16 caractères minimum, distinct de celui des webhooks. Sans
  jeton, `/metrics` est désactivé. La lecture n'interroge aucun service : elle rend les derniers
  états connus (services, disque, orphelins, alertes), sans titre ni nom de compte.

  ```yaml
  scrape_configs:
    - job_name: nasboard
      authorization:
        credentials: <jeton>
      static_configs:
        - targets: ["nasboard:3000"]
  ```

### Connecteurs

Une carte par service. Un connecteur désactivé, ou sans adresse, n'est ni affiché ni
interrogé. Les adresses sont celles que l'on voit **depuis le conteneur NasBoard** : le nom du
conteneur sur un réseau Docker commun (`http://radarr:7878`), ou l'IP du NAS et le port publié.

« Tester » essaie les valeurs du formulaire sans les enregistrer. Pour un secret, un champ vide
signifie « inchangé ».

| Connecteur | Ce qu'il faut |
|---|---|
| Radarr, Sonarr | Clé API (*Settings › General*). Ajouter l'*URL Base* à l'adresse s'il y en a une (`http://radarr:7878/radarr`). |
| qBittorrent | WebUI (API v2, versions 4.x et 5.x). Derrière Gluetun, mettre l'adresse de Gluetun (`http://gluetun:8080`). Identifiant et mot de passe, vides seulement si l'IP de NasBoard est dans la liste blanche. |
| Jellyfin | Clé API (*Tableau de bord › Clés API*). |
| Seerr | Seerr, Overseerr ou Jellyseerr (port 5055), clé API (*Settings › General*). |
| Uptime Kuma | Version 1.x et *slug* d'une page de statut publiée (`public` par défaut). Pas de clé. |
| Arcane | Adresse de l'API (`http://arcane:3552`) et clé API (*Paramètres › Clés API*). NasBoard ne fait que lire : une clé limitée à la lecture des projets et des conteneurs suffit. Seul l'environnement local (`0`) est lu. |

Versions testées : Radarr 7.0, Sonarr 4.0, qBittorrent 5.2, Jellyfin 12.4, Seerr 3.5,
Uptime Kuma 1.23, Arcane 3.3.

Le calcul des orphelins demande au moins Radarr ou Sonarr. Sans client torrent, NasBoard
calcule les médias orphelins mais ne dit rien des fichiers de torrents (voir
[clients torrent](CLIENTS-TORRENT.md)).

### Orphelins

- **Tag « garder »** (`keep` par défaut) : un torrent orphelin qui porte ce tag dans
  qBittorrent n'est jamais proposé à la suppression. La casse est ignorée. Vide : désactivé.
- **Seed obligatoire par tracker** : un ratio et/ou un nombre de jours de seed minimum, à
  atteindre avant qu'un torrent orphelin soit proposé à la suppression.
  - Le tracker est un nom d'hôte (`theoldschool.cc`, qui couvre aussi ses sous-domaines), une
    partie du nom (`c411` couvre `c411.org` et `tk.c411.tw`) ou `*` pour tous les autres.
  - La première règle qui correspond s'applique ; `*` ne sert qu'en dernier recours. L'ordre se
    change avec les flèches.
  - La règle est remplie dès que **l'un** des seuils est atteint (ratio **ou** durée), comme la
    plupart des règles anti « hit and run ».
  - Un torrent orphelin qui ne la remplit pas encore passe dans « En seed obligatoire ». Il
    n'est ni compté ni supprimable, et il revient seul dans les orphelins une fois le seuil
    atteint.

Ces réglages et la liste « Garder » (page Orphelins) s'appliquent tout de suite, sans recalcul.
Ils sont revérifiés juste avant chaque suppression.

### Alertes

**Canal d'envoi.** « Envoyer un test » essaie les valeurs du formulaire sans les enregistrer. Le
secret est chiffré en base, comme ceux des connecteurs.

| Service | Adresse | Secret |
|---|---|---|
| ntfy | Adresse du sujet (`https://ntfy.sh/mon-sujet`). Sur ntfy.sh, qui connaît le sujet lit les messages : choisir un nom difficile à deviner. | Jeton d'accès, facultatif. |
| Gotify | Adresse du serveur. | Jeton d'application. |
| Discord | — | Adresse complète du webhook. |

Les messages contiennent des noms de torrents, de conteneurs et de services : un canal public ou
hébergé ailleurs les voit passer.

**Règles**, vérifiées chaque minute :

| Règle | Défaut | Détail |
|---|---|---|
| Service injoignable | 10 min | Durée de panne avant d'alerter. |
| Conteneur en erreur | activée | Après 10 min. Demande le connecteur Arcane. |
| Scan, orphelins, sauvegarde | activée | Calcul des orphelins : après 90 min d'échec. Sauvegarde : plus de copie depuis 2 jours. |
| Téléchargement ou import coincé | activée, 24 h | Alerte après 30 min. Les heures sans données servent aussi à la page Activité. |
| Disque plein | 90 % | `0` : désactivée. |
| Orphelins | `0` Go | `0` : désactivée. |

**Résumé hebdomadaire** (désactivé par défaut) : un message le lundi à 9 h, dans le fuseau du
conteneur (`TZ`), sur le même canal. Après activation, le premier part le lundi suivant ;
« Envoyer le résumé maintenant » en envoie un tout de suite par le canal **enregistré**. Une
donnée illisible est omise plutôt qu'affichée à tort. Si NasBoard est éteint à l'heure dite, le
résumé part à son retour.

Un message part au début du problème et un autre à la fin ; les problèmes simultanés sont
regroupés. Si l'envoi échoue, il est retenté toutes les cinq minutes et la page le signale.
NasBoard ne peut pas prévenir de sa propre panne, ni de celle du NAS : gardez pour cela une
surveillance extérieure.

### Utilisateurs, Applications, Journal

- **Utilisateurs** : comptes administrateur ou lecteur.
- **Applications** : tuiles de la page d'accueil. Une icône de service s'affiche d'office quand
  le nom de l'app correspond à une icône fournie (Radarr, Uptime Kuma, Immich…). Le champ Icône
  accepte aussi un emoji ou le nom d'une autre icône de la liste.
- **Journal** : connexions, comptes, réglages, suppressions, filtrables par action. Il contient
  les noms des champs modifiés, jamais la valeur d'un secret.

## Mise à jour depuis la 1.x

Au premier démarrage en 2.0, les anciennes variables sont copiées en base, **une seule fois** :
`*_URL`, `*_API_KEY`, `QBITTORRENT_*`, `KUMA_*`, `PATH_MAPPINGS`, `SCAN_INTERVAL_MINUTES`,
`MEDIA_DIRS`, `TORRENT_DIRS`, `WEBHOOK_TOKEN`, `SESSION_*`, `TRASH_DAYS`, `BACKUP_KEEP_DAYS`,
`KEEP_TAG`, `SEED_RULES`, `HTTP_TIMEOUT_MS` et `*_POLL_SECONDS`.

Ensuite, seule l'administration compte. Les variables encore présentes sont ignorées, et le
journal du conteneur les liste par leur nom (jamais leur valeur) au démarrage : retirez-les de
votre `.env`. Si l'une d'elles est invalide au moment de l'import, le conteneur s'arrête avec le
message et rien n'est importé.
