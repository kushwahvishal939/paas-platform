import { exec } from 'child_process';
import { promisify } from 'util';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { App } from '../models/app';

const execAsync = promisify(exec);

export interface BuildResult {
  imageUri: string;
  imageTag: string;
  buildLog: string;
}

/**
 * Build a Docker image using Google Cloud Build.
 * Expects source code to be uploaded to a GCS bucket or submitted inline.
 */
export async function buildImage(
  app: App,
  sourceDir: string,
  version: number
): Promise<BuildResult> {
  const imageTag = `v${version}-${Date.now()}`;
  const imageUri = `${env.GCR_HOSTNAME}/${env.GCP_PROJECT_ID}/${app.slug}:${imageTag}`;

  logger.info('Starting Cloud Build', { appId: app.id, imageUri });

  // Generate Dockerfile if not present in source
  const dockerfile = generateDockerfile(app.runtime, app.port);

  const cloudbuildYaml = generateCloudBuildConfig(imageUri);

  try {
    // Submit build to Cloud Build
    const { stdout, stderr } = await execAsync(
      `gcloud builds submit \
        --project=${env.GCP_PROJECT_ID} \
        --region=${env.GCP_REGION} \
        --tag=${imageUri} \
        --timeout=600s \
        --quiet \
        ${sourceDir}`,
      { maxBuffer: 10 * 1024 * 1024 }
    );

    const buildLog = stdout + '\n' + stderr;
    logger.info('Cloud Build completed', { appId: app.id, imageUri });

    return { imageUri, imageTag, buildLog };
  } catch (error: any) {
    logger.error('Cloud Build failed', { appId: app.id, error: error.message });
    throw new Error(`Build failed: ${error.stderr || error.message}`);
  }
}

/**
 * Build image locally using Docker (for development/testing).
 */
export async function buildImageLocal(
  app: App,
  sourceDir: string,
  version: number
): Promise<BuildResult> {
  const imageTag = `v${version}-${Date.now()}`;
  const imageUri = `${env.GCR_HOSTNAME}/${env.GCP_PROJECT_ID}/${app.slug}:${imageTag}`;

  logger.info('Starting local Docker build', { appId: app.id, imageUri });

  try {
    const { stdout, stderr } = await execAsync(
      `docker build -t ${imageUri} ${sourceDir}`,
      { maxBuffer: 10 * 1024 * 1024 }
    );

    // Push to GCR
    await execAsync(`docker push ${imageUri}`);

    return {
      imageUri,
      imageTag,
      buildLog: stdout + '\n' + stderr,
    };
  } catch (error: any) {
    throw new Error(`Local build failed: ${error.message}`);
  }
}

function generateDockerfile(runtime: 'nodejs' | 'python', port: number): string {
  if (runtime === 'nodejs') {
    return `FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci --only=production
COPY . .
RUN npm run build 2>/dev/null || true

FROM node:20-alpine
WORKDIR /app
RUN addgroup -g 1001 -S appuser && adduser -S appuser -u 1001
COPY --from=builder /app .
USER appuser
EXPOSE ${port}
CMD ["node", "index.js"]
`;
  }

  return `FROM python:3.12-slim AS builder
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir --user -r requirements.txt

FROM python:3.12-slim
WORKDIR /app
RUN useradd -m -u 1001 appuser
COPY --from=builder /root/.local /home/appuser/.local
COPY . .
ENV PATH=/home/appuser/.local/bin:$PATH
USER appuser
EXPOSE ${port}
CMD ["python", "app.py"]
`;
}

function generateCloudBuildConfig(imageUri: string): string {
  return `steps:
  - name: 'gcr.io/cloud-builders/docker'
    args: ['build', '-t', '${imageUri}', '.']
images:
  - '${imageUri}'
timeout: '600s'
options:
  machineType: 'E2_HIGHCPU_8'
`;
}

export { generateDockerfile, generateCloudBuildConfig };
