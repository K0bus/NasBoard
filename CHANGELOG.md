# Changelog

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
