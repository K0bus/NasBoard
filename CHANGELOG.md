# Changelog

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
