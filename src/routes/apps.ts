import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth';
import * as appService from '../services/appService';
import { ForbiddenError } from '../utils/errors';

const router = Router();

// All routes require authentication
router.use(authenticate);

const createAppSchema = z.object({
  name: z.string().min(1).max(100),
  runtime: z.enum(['nodejs', 'python']),
  port: z.number().int().min(1).max(65535).optional(),
});

// Create app
router.post('/', requireRole('admin', 'developer'), async (req: Request, res: Response) => {
  const { name, runtime, port } = createAppSchema.parse(req.body);
  const app = await appService.createApp(name, runtime, req.user!.userId, port);
  res.status(201).json({ app });
});

// List user's apps
router.get('/', async (req: Request, res: Response) => {
  const apps = await appService.listApps(req.user!.userId);
  res.json({ apps });
});

// Get single app
router.get('/:appId', async (req: Request, res: Response) => {
  const app = await appService.getApp(req.params.appId);
  await assertAppAccess(req.user!.userId, req.user!.role, app.owner_id);
  res.json({ app });
});

// Get app deployments
router.get('/:appId/deployments', async (req: Request, res: Response) => {
  const app = await appService.getApp(req.params.appId);
  await assertAppAccess(req.user!.userId, req.user!.role, app.owner_id);
  const deployments = await appService.getDeployments(app.id);
  res.json({ deployments });
});

// Delete app
router.delete('/:appId', requireRole('admin', 'developer'), async (req: Request, res: Response) => {
  const app = await appService.getApp(req.params.appId);
  await assertAppAccess(req.user!.userId, req.user!.role, app.owner_id);
  await appService.deleteApp(app.id);
  res.status(204).send();
});

async function assertAppAccess(userId: string, role: string, ownerId: string): Promise<void> {
  if (role === 'admin') return;
  if (userId !== ownerId) {
    throw new ForbiddenError('You do not have access to this app');
  }
}

export default router;
