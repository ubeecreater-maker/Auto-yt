import 'dotenv/config';
import express from 'express';
import path from 'path';
import { createApiApp } from './server/createApiApp.js';

const PORT = Number(process.env.PORT) || 3000;
const app = createApiApp();

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`KathaFlow Studio running on http://localhost:${PORT}`);
  });
}

if (!process.env.VERCEL) {
  void startServer();
}

export default app;
