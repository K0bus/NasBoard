# Changelog

## 1.4.0 — 2026-12-19

Orphelins plus fiables.

- **Garder** : un admin coche des orphelins (torrents, fichiers médias, dossiers sans torrent)
  et les met de côté, avec une note facultative. Ils ne sont plus comptés ni proposés à la
  suppression ; « Ne plus garder » les remet dans les listes. Les torrents portant le tag
  qBittorrent `keep` (`KEEP_TAG`) sont gardés aussi.
- **Seed obligatoire** : `SEED_RULES` fixe par tracker un ratio et/ou une durée de seed
  minimum. Un torrent orphelin qui ne les a pas atteints est listé à part, avec ce qu'il lui
  reste à faire, et n'est pas supprimable.
- Garder et les règles de seed s'appliquent sans recalcul et sont revérifiés juste avant toute
  suppression.
- **Hardlinks manquants** : gros fichiers (50 Mo et plus) de même taille et même extension sur
  des inodes différents, c'est-à-dire copiés au lieu d'être liés, avec l'espace récupérable.
  Affichage seulement.
- Tableaux : tri par colonne, recherche, filtres par catégorie et par tracker ; avertissement
  si des éléments cochés sont masqués par un filtre au moment d'envoyer.
- Export CSV de chaque liste (`/orphans/export.csv?list=torrents|media|stray|duplicates|seeding|kept`).

## 1.3.0 — 2026-12-19

- Sauvegarde automatique de la base : une copie par jour, faite à chaud, dans
  `/config/backups`, conservée `BACKUP_KEEP_DAYS` jours (14 par défaut, `0` pour désactiver).
  Les admins voient la date de la dernière copie sur la page Services.
- Page Services : panneau « Espace disque » (utilisé, libre, total de `DATA_ROOT`) avec une
  jauge qui passe à l'orange à 80 % et au rouge à 90 %. Aussi dans `/api/index` (`disk`).

## 1.2.0 — 2026-12-19

- Mode sombre : même verre dépoli sur un fond indigo, couleurs de texte et de statut
  éclaircies pour rester lisibles.
- Le thème suit le réglage du système ; un bouton dans la barre du haut passe en
  automatique, clair ou sombre (choix retenu par navigateur, appliqué avant l'affichage).

## 1.1.2 — 2026-12-19

- Mobile : la barre « Préparer la suppression » ne garde que son bouton, sur toute la largeur.

## 1.1.1 — 2026-12-19

- Tableaux : les chemins gardent une largeur lisible au lieu d'un caractère par ligne, le
  détail du journal des suppressions passe en petit corps.
- Mobile : barre d'action « Préparer la suppression » plus compacte.

## 1.1.0 — 2026-12-19

Nouvelle interface « verre dépoli ».

- Thème clair glassmorphism : fond pastel animé, surfaces translucides, polices Inter et
  Outfit hébergées par l'app (aucune requête externe).
- Animations au clic (pression, onde depuis le pointeur), survols, apparition des pages ;
  toutes coupées si « réduire les animations » est actif.
- Navigation avec icônes et onglet actif ; sur mobile, barre d'onglets en bas de l'écran.
- Cibles tactiles de 44 px, tableaux défilants, grilles adaptatives.
- Le mode sombre automatique est retiré.

## 1.0.0 — 2026-12-19

Première version complète de la spécification.

- Connecteurs Radarr, Sonarr (API v3), qBittorrent (API v2), Jellyfin, Seerr et Uptime Kuma.
- Index SQLite des fichiers de `DATA_ROOT` (inodes 64 bits), scan incrémental planifié et
  rescans ciblés sur webhook Radarr/Sonarr.
- Calcul des orphelins par inode : torrents orphelins (espace libérable, cross-seed), médias
  orphelins, fichiers de torrents sans torrent, médias protégés.
- Comptes locaux administrateur/lecteur (argon2id, sessions, limitation des tentatives,
  journal), CLI `user:*`.
- Page d'accueil des apps du NAS avec statut et uptime Uptime Kuma, import du format Kboard.
- Suppressions manuelles : aperçu, confirmation tapée, revérification avant d'agir, corbeille
  restaurable (`TRASH_DAYS`), journal.
- Packaging : image amd64/arm64, compose d'exemple, documentation d'installation et de
  configuration, `TRUST_PROXY`, garde-fous quand le client torrent est absent ou vide.
- Une suppression de torrent avec données vérifie que le client a vraiment effacé les fichiers.
