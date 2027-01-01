import type { User } from '../auth/users.js';
import type { ServiceStatus, StatusSource } from '../connectors/types.js';
import { DiskPanel, type DiskPanelProps } from './disk-panel.js';
import { IndexPanel, type IndexPanelProps } from './index-panel.js';
import { Layout } from './layout.js';
import { OrphansSummary, type OrphansViewProps } from './orphans.js';
import { StatusGrid } from './status-cards.js';

export function DashboardPage({
  index,
  disk,
  orphans,
  alertCount,
  unwatchedLink,
  user,
  ...props
}: {
  statuses: ServiceStatus[];
  pending: StatusSource[];
  index: IndexPanelProps;
  disk: DiskPanelProps;
  orphans: OrphansViewProps;
  /** Open alerts, for admins. */
  alertCount: number;
  /** Admins with Jellyfin. */
  unwatchedLink: boolean;
  user?: User;
}) {
  return (
    <Layout title="Services — NasBoard" user={user}>
      <h1>Services</h1>
      {alertCount > 0 ? (
        <p class="notice warn">
          {alertCount} alerte{alertCount > 1 ? 's' : ''} en cours.{' '}
          <a href="/admin/alerts">Voir les alertes</a>
        </p>
      ) : (
        ''
      )}
      <section
        class="grid"
        hx-get="/fragments/status"
        hx-trigger="every 30s"
        hx-swap="innerHTML"
        aria-live="polite"
      >
        <StatusGrid {...props} />
      </section>
      <div class="page-head next-section">
        <h1>Stockage</h1>
        {unwatchedLink ? (
          <a class="button" href="/services/unwatched">
            Peu regardés
          </a>
        ) : (
          ''
        )}
      </div>
      <section hx-get="/fragments/disk" hx-trigger="every 60s" hx-swap="innerHTML">
        <DiskPanel {...disk} />
      </section>
      <section hx-get="/fragments/index" hx-trigger="every 15s" hx-swap="innerHTML">
        <IndexPanel {...index} />
      </section>
      <section
        class="stack"
        hx-get="/fragments/orphans-summary?details=1"
        hx-trigger="every 15s"
        hx-swap="innerHTML"
      >
        <OrphansSummary {...orphans} detailsLink={true} />
      </section>
    </Layout>
  );
}
