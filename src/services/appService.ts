import { query, queryOne, withTransaction } from '../config/database';
import { App, Deployment } from '../models/app';
import { toSlug } from '../utils/slug';
import { ConflictError, NotFoundError } from '../utils/errors';

export async function createApp(
  name: string,
  runtime: 'nodejs' | 'python',
  ownerId: string,
  port?: number
): Promise<App> {
  const slug = toSlug(name);

  const existing = await queryOne<App>('SELECT id FROM apps WHERE slug = $1', [slug]);
  if (existing) {
    throw new ConflictError(`App with slug '${slug}' already exists`);
  }

  const [app] = await query<App>(
    `INSERT INTO apps (name, slug, owner_id, runtime, port)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [name, slug, ownerId, runtime, port ?? (runtime === 'nodejs' ? 3000 : 8000)]
  );

  return app;
}

export async function getApp(appId: string): Promise<App> {
  const app = await queryOne<App>('SELECT * FROM apps WHERE id = $1', [appId]);
  if (!app) throw new NotFoundError('App', appId);
  return app;
}

export async function getAppBySlug(slug: string): Promise<App> {
  const app = await queryOne<App>('SELECT * FROM apps WHERE slug = $1', [slug]);
  if (!app) throw new NotFoundError('App', slug);
  return app;
}

export async function listApps(ownerId: string): Promise<App[]> {
  return query<App>(
    `SELECT a.* FROM apps a
     LEFT JOIN app_collaborators ac ON ac.app_id = a.id AND ac.user_id = $1
     WHERE a.owner_id = $1 OR ac.user_id = $1
     ORDER BY a.created_at DESC`,
    [ownerId]
  );
}

export async function updateAppStatus(
  appId: string,
  status: App['status'],
  extra?: Partial<Pick<App, 'namespace' | 'public_url' | 'cloudflare_record_id' | 'current_image' | 'current_image_tag' | 'mongo_database_name' | 'mongo_cluster_id'>>
): Promise<App> {
  const setClauses = ['status = $2'];
  const params: any[] = [appId, status];
  let idx = 3;

  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      if (value !== undefined) {
        setClauses.push(`${key} = $${idx}`);
        params.push(value);
        idx++;
      }
    }
  }

  const [app] = await query<App>(
    `UPDATE apps SET ${setClauses.join(', ')} WHERE id = $1 RETURNING *`,
    params
  );
  if (!app) throw new NotFoundError('App', appId);
  return app;
}

export async function deleteApp(appId: string): Promise<void> {
  const result = await query('DELETE FROM apps WHERE id = $1 RETURNING id', [appId]);
  if (result.length === 0) throw new NotFoundError('App', appId);
}

export async function createDeployment(
  appId: string,
  imageTag: string,
  deployType: Deployment['deploy_type'],
  triggeredBy: string
): Promise<Deployment> {
  // Get next version number
  const latest = await queryOne<{ max_version: number }>(
    'SELECT COALESCE(MAX(version), 0) as max_version FROM deployments WHERE app_id = $1',
    [appId]
  );
  const version = (latest?.max_version ?? 0) + 1;

  const [deployment] = await query<Deployment>(
    `INSERT INTO deployments (app_id, version, image_tag, deploy_type, triggered_by, started_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     RETURNING *`,
    [appId, version, imageTag, deployType, triggeredBy]
  );

  return deployment;
}

export async function updateDeployment(
  deploymentId: string,
  updates: Partial<Pick<Deployment, 'status' | 'image_tag' | 'build_log' | 'deploy_log' | 'error_message' | 'completed_at'>>
): Promise<Deployment> {
  const setClauses: string[] = [];
  const params: any[] = [deploymentId];
  let idx = 2;

  for (const [key, value] of Object.entries(updates)) {
    if (value !== undefined) {
      setClauses.push(`${key} = $${idx}`);
      params.push(value);
      idx++;
    }
  }

  if (setClauses.length === 0) {
    return (await queryOne<Deployment>('SELECT * FROM deployments WHERE id = $1', [deploymentId]))!;
  }

  const [deployment] = await query<Deployment>(
    `UPDATE deployments SET ${setClauses.join(', ')} WHERE id = $1 RETURNING *`,
    params
  );
  return deployment;
}

export async function getDeployments(appId: string, limit = 20): Promise<Deployment[]> {
  return query<Deployment>(
    'SELECT * FROM deployments WHERE app_id = $1 ORDER BY version DESC LIMIT $2',
    [appId, limit]
  );
}

export async function getLatestDeployment(appId: string): Promise<Deployment | null> {
  return queryOne<Deployment>(
    'SELECT * FROM deployments WHERE app_id = $1 ORDER BY version DESC LIMIT 1',
    [appId]
  );
}
