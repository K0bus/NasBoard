# Clients torrent

| Client | État |
|---|---|
| qBittorrent 4.x / 5.x (WebUI, API v2) | pris en charge |
| Transmission, Deluge, rTorrent/ruTorrent, … | pas encore : un adaptateur suffit (voir plus bas) |
| aucun | possible, avec des fonctions réduites |

## Ce que NasBoard demande au client

- la liste des torrents, avec état, catégorie, taille, ratio, temps de seed et tracker ;
- les fichiers de chaque torrent, en **chemins absolus** ;
- pour les suppressions seulement : retirer des torrents, avec ou sans leurs données.

C'est tout : NasBoard ne met rien en pause, n'ajoute rien et ne change aucun réglage.

## qBittorrent

- Adresse (*Administration › Connecteurs*) : celle de la WebUI vue depuis NasBoard. Derrière un VPN de type Gluetun,
  c'est l'adresse du conteneur VPN (`http://gluetun:8080`).
- Identifiants : ceux de la WebUI. Si *Bypass authentication for clients in whitelisted IP
  subnets* couvre le réseau de NasBoard, ils peuvent rester vides.
- *Options > WebUI* : si *Enable Host header validation* est coché, ajouter le nom utilisé dans
  l'adresse du connecteur (ex. `gluetun`) à la liste des domaines.
- Catégories : NasBoard lit celles de Radarr/Sonarr (*Download Clients*) pour distinguer les
  torrents gérés par un *arr des autres (marqués « hors *arr »). Les catégories de cross-seed
  préfixées (`movies.cross`) comptent comme gérées.

## Sans client torrent

Laisser le connecteur qBittorrent désactivé. NasBoard affiche toujours l'état des services, l'index des
fichiers et les **médias orphelins** (fichiers de la bibliothèque inconnus des *arr et sans
hardlink vers les téléchargements). Il ne classe en revanche **aucun fichier de torrent** : sans
la liste des torrents, il ne saurait pas lesquels sont encore en seed.

Pour la même raison, si le client répond mais ne liste aucun torrent alors que les dossiers de
torrents sont remplis, le calcul des orphelins s'arrête plutôt que de tout déclarer orphelin.

## Écrire un adaptateur

L'interface est `TorrentClient` dans [`src/connectors/types.ts`](../src/connectors/types.ts) :

```ts
interface TorrentClient {
  readonly id: ServiceId;          // ajouter le nouvel identifiant au type ServiceId
  readonly name: string;           // nom affiché
  status(): Promise<ServiceStatus>; // version, santé, compteurs (sans URL ni secret)
  listTorrents(): Promise<Torrent[]>;
  listFiles(hash: string): Promise<TorrentFile[]>; // chemins absolus, correspondances appliquées
  deleteTorrents(hashes: string[], deleteFiles: boolean): Promise<void>;
}
```

Étapes, sur le modèle de [`qbittorrent.ts`](../src/connectors/qbittorrent.ts) :

1. `src/connectors/<client>.ts` : appels HTTP avec `HttpClient` de `http.ts` (délai, erreurs
   sans corps de réponse), états du client ramenés aux `TorrentState` communs (`downloading`,
   `seeding`, `paused`, `stalled`, `checking`, `queued`, `error`, `other`), chemins passés par
   `mapPath`. Le `hash` est l'info-hash en hexadécimal : c'est ce que Radarr et Sonarr
   rapportent comme `downloadId` (comparé sans tenir compte de la casse).
2. `deleteTorrents` : refuser toute entrée qui n'est pas un hash valide, ne jamais accepter de
   valeur du genre « all », ne rien appeler pour une liste vide.
3. `src/settings/schema.ts` : un identifiant de connecteur, son libellé et son type
   (clé API ou identifiants) ; une seule configuration de client torrent à la fois.
4. `src/services/registry.ts` : construire l'adaptateur dans `torrentClient`.
5. Tests : réponses réelles enregistrées dans `test/fixtures/<client>/`, et un test par cas
   (authentification, liste, fichiers, suppression, erreurs HTTP), comme
   `test/qbittorrent.test.ts`.

Le reste (orphelins, suppressions, journal) ne dépend que de l'interface.
