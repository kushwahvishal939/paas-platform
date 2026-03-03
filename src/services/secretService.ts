import { SecretsManagerClient, CreateSecretCommand, PutSecretValueCommand, GetSecretValueCommand, DeleteSecretCommand } from '@aws-sdk/client-secrets-manager';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { query } from '../config/database';
import { AppSecret } from '../models/app';
import * as k8sService from './kubernetesService';

const client = new SecretsManagerClient({ region: env.AWS_REGION });

/**
 * Store or update a secret value in AWS Secrets Manager.
 * Returns the secret ARN and version.
 */
async function storeInSecretsManager(
  secretId: string,
  value: string
): Promise<{ name: string; version: string }> {
  // Try create, fall back to put
  try {
    const create = await client.send(new CreateSecretCommand({
      Name: secretId,
      SecretString: value,
      Tags: [{ Key: 'managed-by', Value: 'paas-control-plane' }],
    }));
    return { name: create.ARN!, version: create.VersionId ?? '1' };
  } catch (err: any) {
    // If already exists, put new version
    if (err.name !== 'ResourceExistsException') throw err;
    const put = await client.send(new PutSecretValueCommand({
      SecretId: secretId,
      SecretString: value,
    }));
    return { name: secretId, version: put.VersionId ?? 'latest' };
  }
}

async function getFromSecretsManager(secretId: string, versionId?: string): Promise<string> {
  const resp = await client.send(new GetSecretValueCommand({
    SecretId: secretId,
    VersionId: versionId,
  }));
  if (!resp.SecretString) throw new Error(`Secret ${secretId} is empty`);
  return resp.SecretString;
}

async function deleteFromSecretsManager(secretId: string): Promise<void> {
  try {
    await client.send(new DeleteSecretCommand({
      SecretId: secretId,
      ForceDeleteWithoutRecovery: true,
    }));
  } catch (err: any) {
    if (err.name !== 'ResourceNotFoundException') throw err;
  }
}

// ─── App Secret Operations ───────────────────────────────────────────────────

export async function mergeSecrets(
  appId: string,
  appSlug: string,
  newSecrets: Record<string, string>
): Promise<{ added: string[]; skipped: string[] }> {
  const added: string[] = [];
  const skipped: string[] = [];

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

    const secretId = toSecretId(appSlug, key);
    const { name, version } = await storeInSecretsManager(secretId, value);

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

export async function setSecrets(
  appId: string,
  appSlug: string,
  secrets: Record<string, string>
): Promise<void> {
  for (const [key, value] of Object.entries(secrets)) {
    const secretId = toSecretId(appSlug, key);
    const { name, version } = await storeInSecretsManager(secretId, value);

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

export async function getAllSecrets(appId: string): Promise<Record<string, string>> {
  const secrets = await query<AppSecret>(
    'SELECT * FROM app_secrets WHERE app_id = $1',
    [appId]
  );

  const result: Record<string, string> = {};
  for (const secret of secrets) {
    try {
      result[secret.key] = await getFromSecretsManager(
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

export async function deleteAllSecrets(appId: string, appSlug: string): Promise<void> {
  const secrets = await query<AppSecret>(
    'SELECT * FROM app_secrets WHERE app_id = $1',
    [appId]
  );

  for (const secret of secrets) {
    const secretId = toSecretId(appSlug, secret.key);
    await deleteFromSecretsManager(secretId);
  }

  await query('DELETE FROM app_secrets WHERE app_id = $1', [appId]);
  logger.info('All secrets deleted', { appId, count: secrets.length });
}

export function parseEnvFile(content: string): Record<string, string> {
  const result: Record<string, string> = {};

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;

    const key = trimmed.substring(0, eqIndex).trim();
    let value = trimmed.substring(eqIndex + 1).trim();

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

function toSecretId(appSlug: string, key: string): string {
  return `paas-${appSlug}-${key}`.toLowerCase().replace(/[^a-z0-9-_]/g, '-');
}
