import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';
import { registerActivityRoutes } from './activity.js';
import { registerAdminRoutes } from './admin.js';
import { registerIndexApi } from './api/index-api.js';
import { registerOrphansApi } from './api/orphans-api.js';
import { registerStatusApi } from './api/status.js';
import { registerAuthRoutes } from './auth.js';
import { registerContainerRoutes } from './containers.js';
import { registerDashboardRoutes } from './dashboard.js';
import { registerDeletionRoutes } from './deletions.js';
import { registerHealthRoutes } from './health.js';
import { registerHistoryRoutes } from './history.js';
import { registerHomeRoutes } from './home.js';
import { registerMetricsRoutes } from './metrics.js';
import { registerOrphanRoutes } from './orphans.js';
import { registerUnwatchedRoutes } from './unwatched.js';
import { registerUpcomingRoutes } from './upcoming.js';
import { registerWebhookRoutes } from './webhooks.js';

export function registerRoutes(app: FastifyInstance, ctx: AppContext): void {
  registerHealthRoutes(app, ctx);
  registerAuthRoutes(app, ctx);
  registerStatusApi(app, ctx);
  registerIndexApi(app, ctx);
  registerOrphansApi(app, ctx);
  registerWebhookRoutes(app, ctx);
  registerHomeRoutes(app, ctx);
  registerUpcomingRoutes(app, ctx);
  registerDashboardRoutes(app, ctx);
  registerActivityRoutes(app, ctx);
  registerHistoryRoutes(app, ctx);
  registerUnwatchedRoutes(app, ctx);
  registerMetricsRoutes(app, ctx);
  registerOrphanRoutes(app, ctx);
  registerDeletionRoutes(app, ctx);
  registerContainerRoutes(app, ctx);
  registerAdminRoutes(app, ctx);
}
