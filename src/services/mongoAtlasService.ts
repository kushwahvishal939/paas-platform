import { env } from '../config/env';
import { logger } from '../utils/logger';
import crypto from 'crypto';

const ATLAS_API_BASE = 'https://cloud.mongodb.com/api/atlas/v2';

interface AtlasAuth {
  publicKey: string;
  privateKey: string;
}

function getAuth(): AtlasAuth {
  return {
    publicKey: env.MONGO_ATLAS_PUBLIC_KEY,
    privateKey: env.MONGO_ATLAS_PRIVATE_KEY,
  };
}

function authHeaders(): Record<string, string> {
  const { publicKey, privateKey } = getAuth();
  const credentials = Buffer.from(`${publicKey}:${privateKey}`).toString('base64');
  return {
    'Content-Type': 'application/json',
    Accept: 'application/vnd.atlas.2023-11-15+json',
    Authorization: `Basic ${credentials}`,
  };
}

async function atlasRequest<T>(
  method: string,
  path: string,
  body?: object
): Promise<T> {
  const url = `${ATLAS_API_BASE}${path}`;
  const response = await fetch(url, {
    method,
    headers: authHeaders(),
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`Atlas API error (${response.status}): ${errorBody}`);
  }

  if (response.status === 204) return {} as T;
  return response.json() as Promise<T>;
}

export interface ProvisionedDatabase {
  databaseName: string;
  username: string;
  password: string;
  connectionString: string;
}

/**
 * Provision a new database user and database for an app on the shared Atlas cluster.
 * Each app gets its own database and dedicated user with access only to that database.
 */
export async function provisionDatabase(appSlug: string): Promise<ProvisionedDatabase> {
  const projectId = env.MONGO_ATLAS_PROJECT_ID;
  const clusterName = env.MONGO_ATLAS_CLUSTER_NAME;
  const databaseName = `app_${appSlug.replace(/-/g, '_')}`;
  const username = `user_${appSlug.replace(/-/g, '_')}`;
  const password = generateSecurePassword();

  logger.info('Provisioning MongoDB database', { appSlug, databaseName });

  // Create database user with scoped access
  await atlasRequest('POST', `/groups/${projectId}/databaseUsers`, {
    groupId: projectId,
    databaseName: 'admin',
    username,
    password,
    roles: [
      {
        roleName: 'readWrite',
        databaseName,
      },
    ],
    scopes: [
      {
        name: clusterName,
        type: 'CLUSTER',
      },
    ],
  });

  logger.info('MongoDB user created', { username, databaseName });

  // Get cluster connection string
  const cluster = await atlasRequest<any>(
    'GET',
    `/groups/${projectId}/clusters/${clusterName}`
  );

  const srvAddress = cluster.connectionStrings?.standardSrv;
  if (!srvAddress) {
    throw new Error('Could not retrieve cluster connection string');
  }

  const connectionString = `${srvAddress.replace(
    'mongodb+srv://',
    `mongodb+srv://${username}:${encodeURIComponent(password)}@`
  )}/${databaseName}?retryWrites=true&w=majority`;

  return {
    databaseName,
    username,
    password,
    connectionString,
  };
}

/**
 * Delete a database user (used during app teardown).
 */
export async function deleteDatabase(appSlug: string): Promise<void> {
  const projectId = env.MONGO_ATLAS_PROJECT_ID;
  const username = `user_${appSlug.replace(/-/g, '_')}`;

  logger.info('Deleting MongoDB user', { username });

  try {
    await atlasRequest(
      'DELETE',
      `/groups/${projectId}/databaseUsers/admin/${username}`
    );
  } catch (error: any) {
    // Ignore 404 — user may already be deleted
    if (!error.message.includes('404')) {
      throw error;
    }
  }
}

function generateSecurePassword(): string {
  return crypto.randomBytes(24).toString('base64url');
}
