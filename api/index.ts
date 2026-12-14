import { createApiApp } from '../server/createApiApp.js';

/**
 * Vercel Serverless Function entry point for all `/api/*` routes.
 * Exports the Express app directly (no `app.listen()` on Vercel).
 */
const app = createApiApp();

export default app;
