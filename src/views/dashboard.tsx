import type { ServiceStatus, StatusSource } from '../connectors/types.js';
import { Layout } from './layout.js';
import { StatusGrid } from './status-cards.js';

export function DashboardPage(props: { statuses: ServiceStatus[]; pending: StatusSource[] }) {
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
    </Layout>
  );
}
