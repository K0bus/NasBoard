# NasBoard — règles du projet

- Spécification d'origine : `docs/SPEC.md`. Langue de l'UI et de la doc : français ; code et commentaires : anglais.
- Stack : Node 26, TypeScript (TS 7), Fastify 5, `node:sqlite`, TSX via `@kitajs/html` + htmx, Biome, Vitest, pnpm.
- Imports ESM avec extension `.js`. Vérifier avant de livrer : `pnpm lint && pnpm typecheck && pnpm test`.
- **Échappement** : avec `@kitajs/html`, le texte dynamique n'est PAS échappé par défaut. Toute valeur
  venant d'un service (noms de torrents, messages…) passe par l'attribut `safe` ou `escapeHtml`.
- **Écritures** : les connecteurs sont en lecture seule, sauf `deleteTorrents` (qBittorrent), appelé
  uniquement par `DeletionService` sur un plan prévisualisé et confirmé par un admin. Toute
  suppression est manuelle, revérifiée juste avant d'agir (rescan + recalcul des orphelins) et
  journalisée ; jamais d'action automatique. `/data` reste `:ro` par défaut : l'écriture n'est
  nécessaire que pour supprimer des fichiers (corbeille `.nasboard-trash`, jamais indexée).
- **Alertes** (`src/alerts`) : elles informent, sans jamais déclencher d'action. Une donnée illisible laisse
  l'alerte en l'état (ni confirmée, ni résolue). L'URL d'un webhook Discord est un secret.
- **Inodes** : sur Unraid (shfs) les inodes dépassent 2^53. Utiliser `fs.stat(p, { bigint: true })`
  et stocker `(dev, ino)` en TEXT. Les orphelins se calculent par inode (les cross-seed de `data/lnk`
  partagent l'inode des fichiers médias), pas par chemin.
- **Pas d'inotify** (montages shfs/réseau non fiables) : scan incrémental planifié + webhooks *arr.
- **Secrets** : jamais dans le dépôt ni dans les logs, ni dans les réponses envoyées au navigateur
  (`ServiceStatus` ne contient ni URL ni clé). Les corps d'erreur HTTP des services ne sont pas recopiés.
- Déploiement en production : stack `apps/nasboard` du dépôt MyHomeLab (Arcane GitOps, merge sur `main` = déploiement).
