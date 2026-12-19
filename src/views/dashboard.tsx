import type { ServiceStatus, StatusSource } from '../connectors/types.js';
import { IndexPanel, type IndexPanelProps } from './index-panel.js';
import { Layout } from './layout.js';
import { StatusGrid } from './status-cards.js';

export function DashboardPage({
  index,
  ...props
}: {
  statuses: ServiceStatus[];
  pending: StatusSource[];
  index: IndexPanelProps;
}) {
  return (
    <Layout title="NasBoard">
      <h1>Services</h1>
      <section
        class="grid"
        hx-get="/fragments/status"
        hx-trigger="every 30s"
        hx-swap="innerHTML"
        aria-live="polite"
      >
        <StatusGrid {...props} />
      </section>
      <h1>Stockage</h1>
      <section hx-get="/fragments/index" hx-trigger="every 15s" hx-swap="innerHTML">
        <IndexPanel {...index} />
      </section>
    </Layout>
  );
}
