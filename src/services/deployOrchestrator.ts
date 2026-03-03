import { env } from '../config/env';
import { logger } from '../utils/logger';
import { App } from '../models/app';
import * as appService from './appService';
import * as buildService from './buildService';
import * as k8sService from './kubernetesService';
import * as secretService from './secretService';
import * as mongoService from './mongoAtlasService';
import * as cloudflareService from './cloudflareService';
import * as githubService from './githubService';

export interface SourceInput {
  /** Local directory path (direct upload) */
  sourceDir?: string;
  /** GitHub repository URL */
  repoUrl?: string;
  /** Branch or tag to clone (defaults to repo default branch) */
  branch?: string;
  /** GitHub token for private repos */
  githubToken?: string;
  /** Subdirectory within repo (monorepo support) */
  subdir?: string;
}

export interface DeployOptions extends SourceInput {
  appId: string;
  envVars?: Record<string, string>;
  triggeredBy: string;
}

export interface ReplaceOptions extends DeployOptions {
  preserveDatabase: boolean;
}

/**
 * Resolve source input to a local directory path.
 * If repoUrl is provided, clones the repo first.
 * Returns the sourceDir and an optional cleanup function.
 */
async function resolveSource(
  input: SourceInput
): Promise<{ sourceDir: string; cleanup: (() => Promise<void>) | null }> {
  if (input.repoUrl) {
    const result = await githubService.cloneRepo({
      repoUrl: input.repoUrl,
      branch: input.branch,
      token: input.githubToken,
      subdir: input.subdir,
    });
    return {
      sourceDir: result.sourceDir,
      cleanup: () => githubService.cleanup(result.cleanupDir),
    };
  }

  if (input.sourceDir) {
    return { sourceDir: input.sourceDir, cleanup: null };
  }

  throw new Error('Either sourceDir or repoUrl must be provided');
}

// ─── First Deploy ────────────────────────────────────────────────────────────

/**
 * Full first-time deployment pipeline:
 * 1. Create Kubernetes namespace
 * 2. Provision MongoDB database
 * 3. Store DB connection string
 * 4. Build Docker image
 * 5. Push to GCR
 * 6. Create K8s Deployment + Service + Ingress
 * 7. Create Cloudflare DNS record
 * 8. Auto-issue TLS certificate (via cert-manager)
 * 9. Return public URL
 */
export async function firstDeploy(options: DeployOptions): Promise<{
  url: string;
  deploymentId: string;
}> {
  const { appId, envVars, triggeredBy } = options;
  let app = await appService.getApp(appId);

  // Resolve source: clone from GitHub or use local path
  const source = await resolveSource(options);

  const namespaceName = `${env.PLATFORM_NAMESPACE_PREFIX}${app.slug}`;
  const secretName = `${app.slug}-env`;
  const hostname = cloudflareService.getAppHostname(app.slug);

  logger.info('Starting first deploy', { appId: app.id, slug: app.slug });

  // Create deployment record
  const deployment = await appService.createDeployment(
    appId, 'pending', 'first', triggeredBy
  );

  try {
    // Step 1: Create namespace
    await appService.updateAppStatus(appId, 'building', { namespace: namespaceName });
    await appService.updateDeployment(deployment.id, { status: 'building' });
    await k8sService.createNamespace(namespaceName, appId);

    // Step 2: Provision MongoDB
    logger.info('Provisioning MongoDB', { appId });
    const db = await mongoService.provisionDatabase(app.slug);

    // Step 3: Store secrets (DB connection + user env vars)
    const allSecrets: Record<string, string> = {
      MONGODB_URI: db.connectionString,
      DATABASE_NAME: db.databaseName,
      ...(envVars || {}),
    };

    await secretService.setSecrets(appId, app.slug, allSecrets);
    await secretService.syncSecretsToKubernetes(appId, namespaceName, app.slug);

    // Step 4-5: Build and push Docker image
    const buildResult = await buildService.buildImage(app, source.sourceDir, 1);
    await appService.updateDeployment(deployment.id, {
      status: 'pushing',
      image_tag: buildResult.imageTag,
      build_log: buildResult.buildLog,
    });

    // Step 6: Create K8s resources
    await appService.updateDeployment(deployment.id, { status: 'deploying' });
    await appService.updateAppStatus(appId, 'deploying');

    await k8sService.createOrUpdateDeployment(app, namespaceName, buildResult.imageUri, secretName);
    await k8sService.createService(app, namespaceName);
    await k8sService.createIngress(app, namespaceName, hostname);

    // Step 7: Create DNS record
    // The ingress controller's external IP is used as the DNS target.
    const ingressIp = await k8sService.getIngressExternalIp();
    const dns = await cloudflareService.createDnsRecord(app.slug, ingressIp);

    // Step 8: TLS is handled automatically by cert-manager via the Ingress annotation

    // Step 9: Wait for deployment to be ready
    const deploymentName = `${app.slug}-deployment`;
    const ready = await k8sService.waitForDeployment(namespaceName, deploymentName);

    if (!ready) {
      throw new Error('Deployment did not become ready within timeout');
    }

    // Update app with final state
    const publicUrl = cloudflareService.getAppUrl(app.slug);
    app = await appService.updateAppStatus(appId, 'running', {
      public_url: publicUrl,
      cloudflare_record_id: dns.recordId,
      current_image: buildResult.imageUri,
      current_image_tag: buildResult.imageTag,
      mongo_database_name: db.databaseName,
    });

    await appService.updateDeployment(deployment.id, {
      status: 'live',
      completed_at: new Date(),
    });

    logger.info('First deploy completed', { appId, url: publicUrl });
    return { url: publicUrl, deploymentId: deployment.id };

  } catch (error: any) {
    logger.error('First deploy failed', { appId, error: error.message });

    await appService.updateAppStatus(appId, 'failed');
    await appService.updateDeployment(deployment.id, {
      status: 'failed',
      error_message: error.message,
      completed_at: new Date(),
    });

    throw error;
  } finally {
    if (source.cleanup) await source.cleanup();
  }
}

// ─── Redeploy ────────────────────────────────────────────────────────────────

/**
 * Redeploy pipeline (preserves DB, URL, and existing secrets):
 * 1. Build new image version
 * 2. Merge new .env keys only (never overwrite existing)
 * 3. Rolling update deployment
 * 4. Preserve DB and URL
 */
export async function redeploy(options: DeployOptions): Promise<{
  url: string;
  deploymentId: string;
  secretsMergeResult: { added: string[]; skipped: string[] };
}> {
  const { appId, envVars, triggeredBy } = options;
  const app = await appService.getApp(appId);

  if (!app.namespace) {
    throw new Error('App has not been deployed yet. Use first deploy.');
  }

  const namespaceName = app.namespace;
  const secretName = `${app.slug}-env`;

  // Resolve source: clone from GitHub or use local path
  const source = await resolveSource(options);

  logger.info('Starting redeploy', { appId: app.id, slug: app.slug });

  const latestDeployment = await appService.getLatestDeployment(appId);
  const nextVersion = latestDeployment ? latestDeployment.version + 1 : 1;

  const deployment = await appService.createDeployment(
    appId, 'pending', 'redeploy', triggeredBy
  );

  try {
    // Step 1: Build new image
    await appService.updateAppStatus(appId, 'building');
    await appService.updateDeployment(deployment.id, { status: 'building' });

    const buildResult = await buildService.buildImage(app, source.sourceDir, nextVersion);
    await appService.updateDeployment(deployment.id, {
      status: 'pushing',
      image_tag: buildResult.imageTag,
      build_log: buildResult.buildLog,
    });

    // Step 2: Merge secrets (add new keys only, never overwrite)
    let mergeResult = { added: [] as string[], skipped: [] as string[] };
    if (envVars && Object.keys(envVars).length > 0) {
      mergeResult = await secretService.mergeSecrets(appId, app.slug, envVars);
      await secretService.syncSecretsToKubernetes(appId, namespaceName, app.slug);
    }

    // Step 3: Rolling update
    await appService.updateDeployment(deployment.id, { status: 'deploying' });
    await appService.updateAppStatus(appId, 'deploying');

    await k8sService.createOrUpdateDeployment(app, namespaceName, buildResult.imageUri, secretName);

    // Wait for rollout
    const deploymentName = `${app.slug}-deployment`;
    const ready = await k8sService.waitForDeployment(namespaceName, deploymentName);

    if (!ready) {
      throw new Error('Deployment did not become ready within timeout');
    }

    // Update app
    await appService.updateAppStatus(appId, 'running', {
      current_image: buildResult.imageUri,
      current_image_tag: buildResult.imageTag,
    });

    await appService.updateDeployment(deployment.id, {
      status: 'live',
      completed_at: new Date(),
    });

    const url = app.public_url!;
    logger.info('Redeploy completed', { appId, url, mergeResult });

    return { url, deploymentId: deployment.id, secretsMergeResult: mergeResult };

  } catch (error: any) {
    logger.error('Redeploy failed', { appId, error: error.message });

    await appService.updateAppStatus(appId, 'failed');
    await appService.updateDeployment(deployment.id, {
      status: 'failed',
      error_message: error.message,
      completed_at: new Date(),
    });

    throw error;
  } finally {
    if (source.cleanup) await source.cleanup();
  }
}

// ─── Replace ─────────────────────────────────────────────────────────────────

/**
 * Replace deployment:
 * - Option to preserve DB or create new one
 * - Deploy new container
 * - Switch traffic
 * - Clean old resources
 */
export async function replace(options: ReplaceOptions): Promise<{
  url: string;
  deploymentId: string;
}> {
  const { appId, envVars, triggeredBy, preserveDatabase } = options;
  const app = await appService.getApp(appId);

  if (!app.namespace) {
    throw new Error('App has not been deployed yet. Use first deploy.');
  }

  const namespaceName = app.namespace;
  const secretName = `${app.slug}-env`;

  // Resolve source: clone from GitHub or use local path
  const source = await resolveSource(options);

  logger.info('Starting replace', { appId: app.id, preserveDatabase });

  const latestDeployment = await appService.getLatestDeployment(appId);
  const nextVersion = latestDeployment ? latestDeployment.version + 1 : 1;

  const deployment = await appService.createDeployment(
    appId, 'pending', 'replace', triggeredBy
  );

  try {
    await appService.updateAppStatus(appId, 'replacing');
    await appService.updateDeployment(deployment.id, { status: 'building' });

    // Build new image
    const buildResult = await buildService.buildImage(app, source.sourceDir, nextVersion);
    await appService.updateDeployment(deployment.id, {
      status: 'pushing',
      image_tag: buildResult.imageTag,
      build_log: buildResult.buildLog,
    });

    // Handle database
    if (!preserveDatabase) {
      logger.info('Creating new database for replace', { appId });
      // Delete old DB user
      await mongoService.deleteDatabase(app.slug);
      // Provision new DB
      const db = await mongoService.provisionDatabase(app.slug);

      // Replace DB secrets
      await secretService.setSecrets(appId, app.slug, {
        MONGODB_URI: db.connectionString,
        DATABASE_NAME: db.databaseName,
      });
    }

    // Set new env vars (overwrite mode for replace)
    if (envVars && Object.keys(envVars).length > 0) {
      await secretService.setSecrets(appId, app.slug, envVars);
    }

    await secretService.syncSecretsToKubernetes(appId, namespaceName, app.slug);

    // Deploy new container
    await appService.updateDeployment(deployment.id, { status: 'deploying' });
    await k8sService.createOrUpdateDeployment(app, namespaceName, buildResult.imageUri, secretName);

    // Wait for new deployment
    const deploymentName = `${app.slug}-deployment`;
    const ready = await k8sService.waitForDeployment(namespaceName, deploymentName);

    if (!ready) {
      throw new Error('Replacement deployment did not become ready');
    }

    // Update app
    await appService.updateAppStatus(appId, 'running', {
      current_image: buildResult.imageUri,
      current_image_tag: buildResult.imageTag,
    });

    await appService.updateDeployment(deployment.id, {
      status: 'live',
      completed_at: new Date(),
    });

    const url = app.public_url!;
    logger.info('Replace completed', { appId, url });

    return { url, deploymentId: deployment.id };

  } catch (error: any) {
    logger.error('Replace failed', { appId, error: error.message });

    await appService.updateAppStatus(appId, 'failed');
    await appService.updateDeployment(deployment.id, {
      status: 'failed',
      error_message: error.message,
      completed_at: new Date(),
    });

    throw error;
  } finally {
    if (source.cleanup) await source.cleanup();
  }
}

// ─── Teardown ────────────────────────────────────────────────────────────────

/**
 * Full teardown: remove all resources for an app.
 */
export async function teardown(appId: string): Promise<void> {
  const app = await appService.getApp(appId);

  logger.info('Starting teardown', { appId, slug: app.slug });

  // Delete K8s resources (namespace deletion cascades)
  if (app.namespace) {
    await k8sService.deleteAppResources(app, app.namespace);
  }

  // Delete DNS record
  if (app.cloudflare_record_id) {
    await cloudflareService.deleteDnsRecord(app.cloudflare_record_id);
  }

  // Delete MongoDB user/database
  await mongoService.deleteDatabase(app.slug);

  // Delete secrets from Secret Manager
  await secretService.deleteAllSecrets(appId, app.slug);

  // Delete app from database
  await appService.deleteApp(appId);

  logger.info('Teardown completed', { appId, slug: app.slug });
}


