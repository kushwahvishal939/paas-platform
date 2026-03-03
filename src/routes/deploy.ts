import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth';
import * as appService from '../services/appService';
import * as deployOrchestrator from '../services/deployOrchestrator';
import * as secretService from '../services/secretService';
import { ForbiddenError, ValidationError } from '../utils/errors';

const router = Router();
router.use(authenticate);
router.use(requireRole('admin', 'developer'));

// Source can be a local directory OR a GitHub repo URL (at least one required)
const deploySchema = z.object({
  sourceDir: z.string().min(1).optional(),
  repoUrl: z.string().url().optional(),
  branch: z.string().optional(),
  githubToken: z.string().optional(),
  subdir: z.string().optional(),
  envVars: z.record(z.string()).optional(),
}).refine(
  (data) => data.sourceDir || data.repoUrl,
  { message: 'Either sourceDir or repoUrl must be provided' }
);

const replaceSchema = deploySchema.and(z.object({
  preserveDatabase: z.boolean().default(true),
}));

const secretsSchema = z.object({
  envContent: z.string().optional(),
  envVars: z.record(z.string()).optional(),
});

// ─── First Deploy ────────────────────────────────────────────────────────────

router.post('/:appId/deploy', async (req: Request, res: Response) => {
  const body = deploySchema.parse(req.body);
  const app = await appService.getApp(req.params.appId);
  await assertOwnership(req.user!.userId, req.user!.role, app.owner_id);

  if (app.status === 'running') {
    throw new ValidationError('App is already deployed. Use redeploy or replace.');
  }

  const result = await deployOrchestrator.firstDeploy({
    appId: app.id,
    sourceDir: body.sourceDir,
    repoUrl: body.repoUrl,
    branch: body.branch,
    githubToken: body.githubToken,
    subdir: body.subdir,
    envVars: body.envVars,
    triggeredBy: req.user!.userId,
  });

  res.status(201).json({
    message: 'Deployment started',
    url: result.url,
    deploymentId: result.deploymentId,
  });
});

// ─── Redeploy ────────────────────────────────────────────────────────────────

router.post('/:appId/redeploy', async (req: Request, res: Response) => {
  const body = deploySchema.parse(req.body);
  const app = await appService.getApp(req.params.appId);
  await assertOwnership(req.user!.userId, req.user!.role, app.owner_id);

  const result = await deployOrchestrator.redeploy({
    appId: app.id,
    sourceDir: body.sourceDir,
    repoUrl: body.repoUrl,
    branch: body.branch,
    githubToken: body.githubToken,
    subdir: body.subdir,
    envVars: body.envVars,
    triggeredBy: req.user!.userId,
  });

  res.json({
    message: 'Redeployment completed',
    url: result.url,
    deploymentId: result.deploymentId,
    secrets: {
      added: result.secretsMergeResult.added,
      skipped: result.secretsMergeResult.skipped,
    },
  });
});

// ─── Replace ─────────────────────────────────────────────────────────────────

router.post('/:appId/replace', async (req: Request, res: Response) => {
  const body = replaceSchema.parse(req.body);
  const app = await appService.getApp(req.params.appId);
  await assertOwnership(req.user!.userId, req.user!.role, app.owner_id);

  const result = await deployOrchestrator.replace({
    appId: app.id,
    sourceDir: body.sourceDir,
    repoUrl: body.repoUrl,
    branch: body.branch,
    githubToken: body.githubToken,
    subdir: body.subdir,
    envVars: body.envVars,
    triggeredBy: req.user!.userId,
    preserveDatabase: body.preserveDatabase,
  });

  res.json({
    message: 'Replacement completed',
    url: result.url,
    deploymentId: result.deploymentId,
  });
});

// ─── Secrets Management ──────────────────────────────────────────────────────

router.post('/:appId/secrets', async (req: Request, res: Response) => {
  const { envContent, envVars } = secretsSchema.parse(req.body);
  const app = await appService.getApp(req.params.appId);
  await assertOwnership(req.user!.userId, req.user!.role, app.owner_id);

  let secrets: Record<string, string> = {};

  if (envContent) {
    secrets = { ...secrets, ...secretService.parseEnvFile(envContent) };
  }
  if (envVars) {
    secrets = { ...secrets, ...envVars };
  }

  if (Object.keys(secrets).length === 0) {
    throw new ValidationError('No secrets provided');
  }

  const result = await secretService.mergeSecrets(app.id, app.slug, secrets);

  // Sync to K8s if app is deployed
  if (app.namespace) {
    await secretService.syncSecretsToKubernetes(app.id, app.namespace, app.slug);
  }

  res.json({
    message: 'Secrets merged',
    added: result.added,
    skipped: result.skipped,
  });
});

// ─── Teardown ────────────────────────────────────────────────────────────────

router.delete('/:appId/teardown', async (req: Request, res: Response) => {
  const app = await appService.getApp(req.params.appId);
  await assertOwnership(req.user!.userId, req.user!.role, app.owner_id);

  await deployOrchestrator.teardown(app.id);

  res.json({ message: 'App torn down and all resources deleted' });
});

async function assertOwnership(userId: string, role: string, ownerId: string): Promise<void> {
  if (role === 'admin') return;
  if (userId !== ownerId) {
    throw new ForbiddenError('You do not own this app');
  }
}

export default router;
