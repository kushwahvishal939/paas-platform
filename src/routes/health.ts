import { Router, Request, Response } from 'express';
import { pool } from '../config/database';
import { authenticate, requireRole } from '../middleware/auth';
import * as healthService from '../services/healthService';
import * as appService from '../services/appService';

const router = Router();

// Public health endpoint for the control plane itself
router.get('/health', async (_req: Request, res: Response) => {
  try {
    await pool.query('SELECT 1');
    res.json({
      status: 'healthy',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
    });
  } catch {
    res.status(503).json({
      status: 'unhealthy',
      timestamp: new Date().toISOString(),
    });
  }
});

// App health endpoints (authenticated)
router.get('/apps/:appId/health', authenticate, async (req: Request, res: Response) => {
  const app = await appService.getApp(req.params.appId);
  const health = await healthService.checkAppHealth(app);
  res.json(health);
});

router.get('/apps/:appId/health/history', authenticate, async (req: Request, res: Response) => {
  const app = await appService.getApp(req.params.appId);
  const limit = parseInt(req.query.limit as string) || 100;
  const history = await healthService.getHealthHistory(app.id, limit);
  res.json({ history });
});

// Admin: check all apps health
router.get(
  '/admin/health',
  authenticate,
  requireRole('admin'),
  async (_req: Request, res: Response) => {
    const results = await healthService.checkAllAppsHealth();
    res.json({
      total: results.length,
      healthy: results.filter((r) => r.status === 'healthy').length,
      unhealthy: results.filter((r) => r.status === 'unhealthy').length,
      unknown: results.filter((r) => r.status === 'unknown').length,
      apps: results,
    });
  }
);

export default router;
