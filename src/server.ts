import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { env } from './config/env';
import { initDatabase } from './config/database';
import { errorHandler } from './middleware/errorHandler';
import { logger } from './utils/logger';
import { initKubeClient } from './services/kubernetesService';

import authRoutes from './routes/auth';
import appRoutes from './routes/apps';
import deployRoutes from './routes/deploy';
import healthRoutes from './routes/health';

async function main() {
  const app = express();

  // Middleware
  app.use(helmet());
  app.use(cors());
  app.use(express.json({ limit: '50mb' }));
  app.use(morgan('combined', {
    stream: { write: (msg: string) => logger.info(msg.trim()) },
  }));

  // Routes
  app.use('/health', healthRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/apps', appRoutes);
  app.use('/api/deploy', deployRoutes);
  app.use('/api/monitoring', healthRoutes);

  // Error handler (must be last)
  app.use(errorHandler);

  // Initialize services
  await initDatabase();

  try {
    initKubeClient();
    logger.info('Kubernetes client initialized');
  } catch (err: any) {
    logger.warn('Kubernetes client not available (OK for local dev)', {
      error: err.message,
    });
  }

  // Start server
  app.listen(env.PORT, () => {
    logger.info(`Control plane running on port ${env.PORT}`, {
      env: env.NODE_ENV,
    });
  });
}

main().catch((err) => {
  logger.error('Failed to start server', { error: err.message, stack: err.stack });
  process.exit(1);
});
