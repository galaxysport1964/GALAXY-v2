import express, { type NextFunction, type Request, type Response } from 'express';
import { ensureDatabaseReady, isDatabaseConfigured } from './db.ts';
import { hashPassword, verifyPassword } from './auth.ts';
import { authRouter } from './routes/authRoutes.ts';
import { inventoryRouter } from './routes/inventoryRoutes.ts';
import { posRouter } from './routes/posRoutes.ts';
import { financeRouter } from './routes/financeRoutes.ts';
import { adminRouter } from './routes/adminRoutes.ts';
import { waiterRouter } from './routes/waiterRoutes.ts';

export function createApiApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '5mb' }));

  // Health endpoint (never crashes when DATABASE_URL is missing)
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'galaxy-inn',
      database: isDatabaseConfigured() ? 'configured' : 'unconfigured',
    });
  });

  // Lazy database schema initialization & env admin sync for serverless cold starts
  app.use('/api', (req, res, next) => {
    if (req.path === '/health') {
      next();
      return;
    }
    if (!isDatabaseConfigured()) {
      res.status(503).json({
        error:
          'PostgreSQL database is not configured. Set DATABASE_URL (for example, your Supabase Postgres connection string) in environment variables.',
        code: 'DATABASE_NOT_CONFIGURED',
      });
      return;
    }
    ensureDatabaseReady(hashPassword, verifyPassword)
      .then(() => next())
      .catch((err) => {
        console.error('[GALAXY INN] Database initialization error:', err);
        res.status(503).json({
          error: 'Unable to connect to PostgreSQL database. Check DATABASE_URL and database availability.',
          code: 'DATABASE_UNAVAILABLE',
        });
      });
  });

  // API Routes
  app.use('/api/auth', authRouter);
  app.use('/api/inventory', inventoryRouter);
  app.use('/api/pos', posRouter);
  app.use('/api/finance', financeRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/waiters', waiterRouter);

  // Unknown API routes return JSON 404
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Sanitized global error handler for API errors
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (!req.path.startsWith('/api')) {
      next(err);
      return;
    }
    console.error('[GALAXY INN] Unhandled API error:', err);
    if (res.headersSent) {
      next(err);
      return;
    }
    res.status(500).json({ error: 'An unexpected server error occurred.' });
  });

  return app;
}
