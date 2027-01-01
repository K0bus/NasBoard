# Changelog

## 2.5.0 — 2027-01-01

- **Recherche rapide** : `Ctrl + K` sur toutes les pages, ou le bouton « Rechercher » de l'accueil,
  pour ouvrir une app ou une page au clavier.
- **Ajouts récents** : films et épisodes importés par Radarr et Sonarr, une ligne par film et par
  saison. Les derniers sur l'accueil, les 14 derniers jours sur `/recent`.
- **Résumé hebdomadaire** (*Administration › Alertes*, désactivé par défaut) : le lundi à 9 h, sur
  le canal des alertes, le disque et son évolution, les ajouts, les sorties à venir, les orphelins,
  les mises à jour et les alertes de la semaine.
- La barre de navigation tient sur une ligne dès 1101 px de large.

## 2.4.0 — 2027-01-01

- **Accueil** : l'état du NAS en tête (alertes, disque, téléchargements, lectures, demandes à
  valider, mises à jour, orphelins), chaque chiffre menant à sa page. Les éléments
  d'administration ne sont montrés qu'aux administrateurs.
- **À venir** : prochaines sorties surveillées par Radarr (cinéma, numérique, physique) et Sonarr,
  par jour. Les prochains jours sur l'accueil, les 30 prochains sur `/upcoming`.
- **Application installable** sur téléphone et ordinateur (en HTTPS), avec une vraie icône.
- Mobile : l'en-tête tient sur une seule ligne.

## 2.3.0 — 2027-01-01

- **Peu regardés** (administrateurs, depuis **Services**) : films et séries que personne n'a lus
  ni complétés depuis 3 mois à 2 ans, d'après Jellyfin et tous comptes confondus, avec leur
  taille. Tri, recherche, filtres (films/séries, jamais vus) et export CSV. Lecture seule.
- **Métriques Prometheus** : `/metrics`, protégé par son propre jeton (*Administration ›
  Général*) et désactivé tant qu'il n'y en a pas.

## 2.2.0 — 2027-01-01

NasBoard prévient quand quelque chose ne va pas.

- **Alertes** (*Administration › Alertes*) : envoi vers **ntfy**, **Gotify** ou **Discord** quand
  un service est injoignable, un conteneur en erreur, le disque presque plein, un scan ou la
  sauvegarde en échec, un téléchargement ou un import coincé, ou les orphelins trop nombreux. Un
  message au début, un à la fin ; les problèmes simultanés sont regroupés. Rien n'est envoyé tant
  qu'aucun canal n'est configuré.
- **Activité** : torrents en cours avec leur avancement, lectures Jellyfin, et « Ça coince » :
  imports bloqués de Radarr/Sonarr avec leur raison, torrents en erreur ou sans données.
- **Historique du stockage** (depuis **Services**) : courbes du disque, des médias, des torrents
  seuls et des orphelins sur 7 jours à 1 an, estimation de la date de disque plein, export CSV.
  Les relevés commencent à l'installation de cette version.
- Corrections :
  - la file de Sonarr omettait les téléchargements sans série reconnue ;
  - la réponse tardive d'un connecteur tout juste modifié pouvait écraser son nouvel état ;
  - des messages renvoyaient encore aux anciennes variables d'environnement.

## 2.1.0 — 2026-12-19

- **Conteneurs** (administrateurs) : tous les conteneurs Docker, groupés par stack compose, lus
  depuis **Arcane** (nouveau connecteur, clé API). Pour chaque service : état et santé, depuis
  quand, image, mise à jour disponible, adresse publique tirée des labels Traefik. Les stacks en
  erreur passent en tête ; filtre texte, « à regarder », « mises à jour », tout déplier/replier.
  Les tâches d'init terminées (code 0) ne comptent pas comme des pannes ; les conteneurs dont
  Arcane ne connaît pas la stack et ceux sans compose sont regroupés à part.
- Arcane a aussi sa carte sur **Services** (stacks, conteneurs, en erreur, mises à jour).
- Lecture seule : seuls le nom, l'image, l'état et l'adresse Traefik sont gardés des réponses
  d'Arcane (ni labels, ni variables d'environnement, ni montages).

## 2.0.0 — 2026-12-19

Toute la configuration passe dans l'interface.

- **Administration** (menu réservé aux admins), avec des onglets :
  - **Général** : index des fichiers, services, sessions, conservation, webhooks ;
  - **Connecteurs** : une carte par service, avec un bouton « Tester » ;
  - **Orphelins** : tag « garder » et règles de seed par tracker, éditables et ordonnables ;
  - **Utilisateurs** et **Applications**, déplacés depuis `/users` et `/apps`, qui redirigent ;
  - **Journal** : paginé, avec un filtre par action.
- Les changements s'appliquent immédiatement, sans redémarrage : connecteurs, polling,
  planification et dossiers du scan, sessions, corbeille, sauvegardes, règles. Ils sont notés au
  journal sans valeur secrète.
- **Secrets chiffrés** en base (AES-256-GCM) : la clé maître est dans `/config/secret.key`,
  créée au premier démarrage, ou dans `NASBOARD_SECRET_KEY`. Les secrets ne sont jamais
  renvoyés au navigateur. Le jeton des webhooks se génère dans le navigateur.
- **Icônes de services** ([Dashboard Icons](https://dashboardicons.com), Apache-2.0, servies par
  NasBoard) sur les cartes Services, les connecteurs et les tuiles d'apps. Une tuile prend
  l'icône qui correspond à son nom ; le champ Icône accepte aussi le nom d'une icône.
- **Migration** : au premier démarrage, les anciennes variables (`*_URL`, `*_API_KEY`,
  `QBITTORRENT_*`, `KUMA_*`, `PATH_MAPPINGS`, `SCAN_INTERVAL_MINUTES`, `MEDIA_DIRS`,
  `TORRENT_DIRS`, `WEBHOOK_TOKEN`, `SESSION_*`, `TRASH_DAYS`, `BACKUP_KEEP_DAYS`, `KEEP_TAG`,
  `SEED_RULES`, `HTTP_TIMEOUT_MS`, `*_POLL_SECONDS`) sont importées une fois. Elles sont
  ensuite **ignorées** : le démarrage les liste par leur nom, pour qu'on les retire du `.env`.
  Restent en variables : `PORT`, `HOST`, `TRUST_PROXY`, `LOG_LEVEL`, `DB_PATH`, `DATA_ROOT`,
  `BACKUP_DIR`, `NASBOARD_SECRET_KEY`.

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
