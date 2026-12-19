import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';
import { registerStatusApi } from './api/status.js';
import { registerDashboardRoutes } from './dashboard.js';
import { registerHealthRoutes } from './health.js';

export function registerRoutes(app: FastifyInstance, ctx: AppContext): void {
  registerHealthRoutes(app, ctx);
  registerStatusApi(app, ctx);
  registerDashboardRoutes(app, ctx);
}
