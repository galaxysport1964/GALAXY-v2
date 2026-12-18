import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { dataDir, initSchema, syncAdminsFromEnv } from './server/db.ts';
import { hashPassword, verifyPassword } from './server/auth.ts';
import { authRouter } from './server/routes/authRoutes.ts';
import { inventoryRouter } from './server/routes/inventoryRoutes.ts';
import { posRouter } from './server/routes/posRoutes.ts';
import { financeRouter } from './server/routes/financeRoutes.ts';
import { adminRouter } from './server/routes/adminRoutes.ts';
import { waiterRouter } from './server/routes/waiterRoutes.ts';

async function startServer() {
  initSchema();
  syncAdminsFromEnv(hashPassword, verifyPassword);

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '5mb' }));

  // Serve uploaded product drink images safely
  app.get('/api/uploads/products/:filename', (req, res) => {
    const filename = req.params['filename'] ?? '';
    if (!/^[a-zA-Z0-9._-]+$/.test(filename)) {
      res.status(400).json({ error: 'Invalid filename.' });
      return;
    }
    const filePath = path.join(dataDir, 'uploads', 'products', filename);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Image not found.' });
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(filePath);
  });

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'pos-galaxy' });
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
    console.log(`POS-GALAXY server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start POS-GALAXY server:', err);
  process.exit(1);
});
