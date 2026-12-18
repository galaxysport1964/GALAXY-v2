import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { createApiApp } from './server/app.ts';
import { ensureDatabaseReady, isDatabaseConfigured } from './server/db.ts';
import { hashPassword, verifyPassword } from './server/auth.ts';

async function startServer() {
  if (isDatabaseConfigured()) {
    try {
      await ensureDatabaseReady(hashPassword, verifyPassword);
      console.log('[GALAXY INN] PostgreSQL schema ready.');
    } catch (err) {
      console.error(
        '[GALAXY INN] PostgreSQL startup check failed (server will retry lazily on API requests):',
        err instanceof Error ? err.message : err
      );
    }
  } else {
    console.warn(
      '[GALAXY INN] DATABASE_URL is not set. API routes will return 503 until a PostgreSQL connection string is configured.'
    );
  }

  const app = createApiApp();

  const isProd = process.env['NODE_ENV'] === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexPath = path.join(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  const port = Number(process.env['PORT'] ?? 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`GALAXY INN server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start GALAXY INN server:', err);
  process.exit(1);
});
