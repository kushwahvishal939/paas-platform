import { SecretManagerServiceClient } from '@google-cloud/secret-manager';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { query, queryOne } from '../config/database';
import { AppSecret } from '../models/app';
import * as k8sService from './kubernetesService';

const client = new SecretManagerServiceClient();

/**
 * Store a secret value in GCP Secret Manager.
 * Returns the full secret resource name.
 */
async function storeInSecretManager(
  secretId: string,
  value: string
): Promise<{ name: string; version: string }> {
  const parent = `projects/${env.GCP_PROJECT_ID}`;

  // Create the secret resource (container)
  try {
    await client.createSecret({
      parent,
      secretId,
      secret: {
        replication: {
          automatic: {},
        },
        labels: {
          'managed-by': 'paas-control-plane',
        },
      },
    });
  } catch (error: any) {
    // 409 = already exists, which is fine
    if (error.code !== 6) throw error;
  }

  // Add a new version with the actual value
  const [version] = await client.addSecretVersion({
    parent: `${parent}/secrets/${secretId}`,
    payload: {
      data: Buffer.from(value),
    },
  });

  return {
    name: `${parent}/secrets/${secretId}`,
    version: version.name!.split('/').pop()!,
  };
}

/**
 * Retrieve a secret value from GCP Secret Manager.
 */
async function getFromSecretManager(secretName: string, version = 'latest'): Promise<string> {
  const [accessResponse] = await client.accessSecretVersion({
    name: `${secretName}/versions/${version}`,
  });

  return accessResponse.payload!.data!.toString();
}

/**
 * Delete a secret from GCP Secret Manager.
 */
async function deleteFromSecretManager(secretId: string): Promise<void> {
  try {
    await client.deleteSecret({
      name: `projects/${env.GCP_PROJECT_ID}/secrets/${secretId}`,
    });
  } catch (error: any) {
    if (error.code !== 5) throw error; // 5 = NOT_FOUND
  }
}

// ─── App Secret Operations ───────────────────────────────────────────────────

/**
 * Merge new secrets with existing ones.
 * 
 * Merge logic:
 * - For each key in newSecrets:
 *   - If key exists in production: SKIP (preserve existing value)
 *   - If key is new: ADD to secret store
 * 
 * This ensures production values are never accidentally overwritten during redeploy.
 */
export async function mergeSecrets(
  appId: string,
  appSlug: string,
  newSecrets: Record<string, string>
): Promise<{ added: string[]; skipped: string[] }> {
  const added: string[] = [];
  const skipped: string[] = [];

  // Get existing secret keys for this app
  const existingSecrets = await query<AppSecret>(
    'SELECT key FROM app_secrets WHERE app_id = $1',
    [appId]
  );
  const existingKeys = new Set(existingSecrets.map((s) => s.key));

  for (const [key, value] of Object.entries(newSecrets)) {
    if (existingKeys.has(key)) {
      skipped.push(key);
      logger.debug('Secret key already exists, skipping', { appId, key });
      continue;
    }

    // Store in GCP Secret Manager
    const secretId = `paas-${appSlug}-${key}`.toLowerCase().replace(/[^a-z0-9-_]/g, '-');
    const { name, version } = await storeInSecretManager(secretId, value);

    // Record in database
    await query(
      `INSERT INTO app_secrets (app_id, key, secret_manager_name, secret_manager_version)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (app_id, key) DO NOTHING`,
      [appId, key, name, version]
    );

    added.push(key);
    logger.info('Secret added', { appId, key });
  }

  return { added, skipped };
}

/**
 * Set secrets (overwrite mode, used for first deploy or explicit overwrite).
 */
export async function setSecrets(
  appId: string,
  appSlug: string,
  secrets: Record<string, string>
): Promise<void> {
  for (const [key, value] of Object.entries(secrets)) {
    const secretId = `paas-${appSlug}-${key}`.toLowerCase().replace(/[^a-z0-9-_]/g, '-');
    const { name, version } = await storeInSecretManager(secretId, value);

    await query(
      `INSERT INTO app_secrets (app_id, key, secret_manager_name, secret_manager_version)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (app_id, key) DO UPDATE SET
         secret_manager_name = EXCLUDED.secret_manager_name,
         secret_manager_version = EXCLUDED.secret_manager_version`,
      [appId, key, name, version]
    );
  }
}

/**
 * Retrieve all secrets for an app and return as key-value pairs.
 */
export async function getAllSecrets(appId: string): Promise<Record<string, string>> {
  const secrets = await query<AppSecret>(
    'SELECT * FROM app_secrets WHERE app_id = $1',
    [appId]
  );

  const result: Record<string, string> = {};
  for (const secret of secrets) {
    try {
      result[secret.key] = await getFromSecretManager(
        secret.secret_manager_name,
        secret.secret_manager_version
      );
    } catch (error: any) {
      logger.error('Failed to retrieve secret', {
        appId,
        key: secret.key,
        error: error.message,
      });
    }
  }

  return result;
}

/**
 * Sync all app secrets to a Kubernetes Secret in the app's namespace.
 * This is called after secret changes to update the running deployment.
 */
export async function syncSecretsToKubernetes(
  appId: string,
  namespaceName: string,
  appSlug: string
): Promise<void> {
  const secrets = await getAllSecrets(appId);
  const secretName = `${appSlug}-env`;

  await k8sService.createOrUpdateSecret(namespaceName, secretName, secrets);
  logger.info('Secrets synced to Kubernetes', { appId, namespaceName, keyCount: Object.keys(secrets).length });
}

/**
 * Delete all secrets for an app from Secret Manager and database.
 */
export async function deleteAllSecrets(appId: string, appSlug: string): Promise<void> {
  const secrets = await query<AppSecret>(
    'SELECT * FROM app_secrets WHERE app_id = $1',
    [appId]
  );

  for (const secret of secrets) {
    const secretId = `paas-${appSlug}-${secret.key}`.toLowerCase().replace(/[^a-z0-9-_]/g, '-');
    await deleteFromSecretManager(secretId);
  }

  await query('DELETE FROM app_secrets WHERE app_id = $1', [appId]);
  logger.info('All secrets deleted', { appId, count: secrets.length });
}

/**
 * Parse a .env file content into key-value pairs.
 */
export function parseEnvFile(content: string): Record<string, string> {
  const result: Record<string, string> = {};

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;

    const key = trimmed.substring(0, eqIndex).trim();
    let value = trimmed.substring(eqIndex + 1).trim();

    // Remove surrounding quotes
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }

    if (key) {
      result[key] = value;
    }
  }

  return result;
}
