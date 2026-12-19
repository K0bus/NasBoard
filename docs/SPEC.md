# Homelab Dashboard — Spécification de départ

Document de cadrage à reprendre dans Claude Code (dépôt vide). Tout ce qui est marqué « à vérifier » doit être confronté à l'instance réelle avant d'être figé.

## 1. Objectif

Un tableau de bord unique pour un homelab Unraid qui :

- affiche l'état des bibliothèques Radarr et Sonarr, du client torrent (qBittorrent en priorité), de Jellyfin et de Seerr ;
- détecte les **fichiers orphelins** et les **torrents orphelins** ;
- affiche une **page d'accueil** listant les apps du NAS, avec statut et uptime issus d'Uptime Kuma ;
- permet des **suppressions manuelles**, avec aperçu et confirmation ;
- gère des **comptes** avec deux rôles : admin (paramétrage, suppressions) et lecteur.

Contraintes : faible consommation, déploiement simple, client torrent interchangeable.

## 2. Environnement cible

- Unraid, applications Docker gérées en GitOps via Arcane (compose versionné dans un dépôt).
- Stack média : Radarr, Sonarr, Jellyfin, Seerr, qBittorrent, Uptime Kuma.
- Accès externe via reverse proxy sur un domaine personnel. L'app ne doit pas être exposée sans authentification.
- Arborescence : `data/torrents/film` et `data/media/film` sur un **même système de fichiers**, pour que les hardlinks fonctionnent. Le conteneur doit monter `data/` en **un seul volume**.

## 3. Stack technique

| Domaine | Choix | Raison |
|---|---|---|
| Langage | Node.js + TypeScript | Langage maintenu par l'auteur |
| Serveur HTTP | Fastify | Léger, rapide |
| Base | SQLite | Pas de service à part, suffisant |
| Frontend | htmx (ou Preact si besoin d'interactivité) | Peu de JS, peu de consommation |
| Auth | Comptes locaux, mots de passe hashés en argon2, sessions | Alternative : Authelia ou Authentik en amont |
| Conteneur | Image multi-architecture, compose fourni | Déploiement Arcane/Unraid |

## 4. Connecteurs

Interface commune `TorrentClient` et `MediaManager`, avec un adaptateur par service.

- **qBittorrent** (API WebUI v2) : liste des torrents, fichiers par torrent, chemins de contenu, suppression torrent seul ou torrent + données. *À vérifier : endpoints et authentification selon la version.*
- **Radarr / Sonarr** (API v3, clé API) : liste des fichiers référencés par film ou série, historique, santé, file d'attente. Lecture seule en premier. Les suppressions de fichiers référencés passent par leur API. *À vérifier : endpoints par version.*
- **Jellyfin** : état du serveur et compteurs par bibliothèque. Non utilisé pour le calcul des orphelins.
- **Seerr** : état et compteurs des demandes. Seerr a fusionné Overseerr et Jellyseerr début 2026 ; un seul connecteur suffit.
- **Uptime Kuma** : statut et uptime à partir des endpoints publics de la status page. *À vérifier sur la version installée.*

## 5. Surveillance et indexation

- **Webhooks Radarr/Sonarr** (Connect > Webhook) sur les événements Download, Upgrade, Rename, Delete : chaque événement déclenche un rescan ciblé du chemin concerné.
- **Scan incrémental planifié** (intervalle configurable, par défaut une heure) : parcours de `data/`, comparaison taille, mtime, inode et nombre de liens (`nlink`) avec l'index SQLite. Seules les différences sont traitées.
- **Pas d'inotify.** Il ne remonte pas fiablement les événements sur un montage réseau, et c'est probablement la cause de la panne de l'ancienne version.
- **qBittorrent** : interrogation toutes les 30 secondes pour l'état des torrents.

## 6. Règles d'orphelins

Définitions :

- **Fichier référencé** : chemin présent dans la liste des fichiers de Radarr ou Sonarr.
- **Torrent actif lié** : torrent qBittorrent dont un fichier de contenu partage l'inode avec un fichier de `data/media`, ou dont le contenu est encore en cours de téléchargement ou de partage.

Règles :

1. **Fichier média orphelin** : présent dans `data/media`, non référencé par Radarr ni Sonarr, et **sans hardlink vers un fichier de torrent** (`nlink` = 1 ou aucun inode commun avec `data/torrents`).
2. **Torrent orphelin** : torrent qBittorrent dont **aucun fichier de contenu n'est référencé** par Radarr ni Sonarr. Cas typique : le fichier a été remplacé par une meilleure qualité, mais le torrent continue de seeder.
3. **Protection** : un fichier encore lié à un torrent actif n'est jamais classé orphelin.

*Cas à trancher pendant les tests : un fichier de torrent sans correspondance dans les *arr mais en seed depuis longtemps.* L'app doit le classer comme torrent orphelin et laisser l'utilisateur décider.

## 7. Suppressions (phase ultérieure)

- Déclenchées uniquement par l'utilisateur, jamais automatiquement.
- Réservées au rôle admin.
- **Aperçu obligatoire** : liste des fichiers et torrents concernés, taille totale libérée estimée.
- Deux actions distinctes : retirer le torrent seul, ou retirer le torrent avec ses données (**défaut**).
- Si une donnée de torrent est encore liée à un fichier média référencé, l'aperçu l'indique : la suppression ne libère pas d'espace et ne casse pas les *arr.
- Pour un fichier référencé, passage par l'API Radarr ou Sonarr.
- Journal des actions : utilisateur, date, éléments supprimés, résultat.

## 8. Authentification et rôles

- Comptes locaux, mot de passe argon2, sessions à durée limitée.
- Rôle **admin** : paramétrage, suppressions, gestion des comptes.
- Rôle **lecteur** : consultation uniquement.
- Clés API des services stockées côté serveur, jamais renvoyées au navigateur.

## 9. Plan de développement

1. **Cadrage** : dépôt, structure, Dockerfile, compose de test, CI basique, tests unitaires en place.
2. **Connecteur Radarr** en lecture seule, testé sur l'instance réelle.
3. **Connecteurs Sonarr, qBittorrent, Jellyfin, Seerr, Kuma**, en lecture seule.
4. **Index SQLite et scan incrémental**, puis webhooks Radarr/Sonarr.
5. **Calcul des orphelins** avec tests sur une arborescence temporaire contenant de vrais hardlinks.
6. **Auth et rôles**.
7. **Page d'accueil** : apps du NAS, statut et uptime.
8. **Suppressions manuelles** avec aperçu, confirmation et journal.
9. **Packaging** : image publique, documentation d'installation et de configuration pour d'autres clients torrent et d'autres NAS.

## 10. Hors périmètre pour la première version

- Suppressions et toute automatisation d'actions.
- Clients torrent autres que qBittorrent.
- Multi-utilisateurs au-delà de deux rôles.

## 11. Points à vérifier avant de démarrer

- Endpoints exacts de l'API qBittorrent et de l'API Radarr/Sonarr sur les versions installées.
- Endpoints publics de la status page Uptime Kuma.
- Présence des hardlinks réels entre `data/torrents` et `data/media` (commande `stat -c '%h %i %n'`).
- Emplacement du dépôt (GitHub privé ou dépôt local) et stratégie de secrets (clés API hors dépôt, via variables d'environnement ou fichier `.env` ignoré).
