import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { createApp } from './server/app.ts';
import {
  broadcastTelemetry,
  collectMonitoringSnapshot,
  persistMonitoringSnapshot,
} from './server/monitoring.ts';
import { evaluateAnomalies } from './server/anomaly.ts';

const PORT = Number(process.env.PORT) || 3000;

async function startServer(): Promise<void> {
  const app = createApp();

  // Seed an initial baseline monitoring snapshot immediately
  const initialSnapshot = collectMonitoringSnapshot();
  persistMonitoringSnapshot(initialSnapshot);

  // Real background monitoring loop (3-second sampling interval)
  setInterval(() => {
    const snapshot = collectMonitoringSnapshot();
    persistMonitoringSnapshot(snapshot);
    const incident = evaluateAnomalies(snapshot);
    broadcastTelemetry('snapshot', snapshot);
    if (incident) {
      broadcastTelemetry('incident_created', incident);
    }
  }, 3000);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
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
    console.log(`EXAMGUARD AI server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start EXAMGUARD AI server:', err);
  process.exit(1);
});
