import { query, queryOne } from '../config/database';
import { App } from '../models/app';
import * as k8sService from './kubernetesService';
import { logger } from '../utils/logger';

interface HealthStatus {
  appId: string;
  slug: string;
  status: 'healthy' | 'unhealthy' | 'unknown';
  kubernetes: {
    ready: boolean;
    availableReplicas: number;
    totalReplicas: number;
  };
  url: string | null;
  responseTimeMs: number | null;
}

/**
 * Check health of a single app by querying its K8s deployment status
 * and optionally pinging its health endpoint.
 */
export async function checkAppHealth(app: App): Promise<HealthStatus> {
  const result: HealthStatus = {
    appId: app.id,
    slug: app.slug,
    status: 'unknown',
    kubernetes: { ready: false, availableReplicas: 0, totalReplicas: 0 },
    url: app.public_url,
    responseTimeMs: null,
  };

  if (!app.namespace || app.status !== 'running') {
    return result;
  }

  try {
    // Check K8s deployment status
    const deploymentName = `${app.slug}-deployment`;
    const k8sStatus = await k8sService.getDeploymentStatus(app.namespace, deploymentName);
    result.kubernetes = k8sStatus;

    // Ping the app's health endpoint
    if (app.public_url) {
      const start = Date.now();
      try {
        const response = await fetch(`${app.public_url}/health`, {
          signal: AbortSignal.timeout(5000),
        });
        result.responseTimeMs = Date.now() - start;
        result.status = response.ok && k8sStatus.ready ? 'healthy' : 'unhealthy';
      } catch {
        result.responseTimeMs = Date.now() - start;
        result.status = k8sStatus.ready ? 'healthy' : 'unhealthy';
      }
    } else {
      result.status = k8sStatus.ready ? 'healthy' : 'unhealthy';
    }

    // Record health check
    await query(
      `INSERT INTO health_checks (app_id, status, response_time_ms)
       VALUES ($1, $2, $3)`,
      [app.id, result.status, result.responseTimeMs]
    );

  } catch (error: any) {
    logger.error('Health check failed', { appId: app.id, error: error.message });
    result.status = 'unknown';
  }

  return result;
}

/**
 * Check health of all running apps.
 */
export async function checkAllAppsHealth(): Promise<HealthStatus[]> {
  const apps = await query<App>(
    "SELECT * FROM apps WHERE status = 'running'"
  );

  const results: HealthStatus[] = [];
  for (const app of apps) {
    const health = await checkAppHealth(app);
    results.push(health);
  }

  return results;
}

/**
 * Get health history for an app.
 */
export async function getHealthHistory(
  appId: string,
  limit = 100
): Promise<Array<{ status: string; response_time_ms: number | null; checked_at: Date }>> {
  return query(
    `SELECT status, response_time_ms, checked_at
     FROM health_checks
     WHERE app_id = $1
     ORDER BY checked_at DESC
     LIMIT $2`,
    [appId, limit]
  );
}

/**
 * Clean up old health check records (keep last 7 days).
 */
export async function cleanupHealthChecks(): Promise<number> {
  const result = await query(
    "DELETE FROM health_checks WHERE checked_at < NOW() - INTERVAL '7 days' RETURNING id"
  );
  return result.length;
}
