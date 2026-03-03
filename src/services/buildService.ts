import { exec } from 'child_process';
import { promisify } from 'util';
import {
  CreateRepositoryCommand,
  DescribeRepositoriesCommand,
  ECRClient,
  GetAuthorizationTokenCommand,
} from '@aws-sdk/client-ecr';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { App } from '../models/app';

const execAsync = promisify(exec);
const ecrClient = new ECRClient({ region: env.AWS_REGION });

export interface BuildResult {
  imageUri: string;
  imageTag: string;
  buildLog: string;
}

/**
 * Build a Docker image locally and push to AWS ECR.
 * Assumes the control-plane environment has Docker + network egress.
 */
export async function buildImage(
  app: App,
  sourceDir: string,
  version: number
): Promise<BuildResult> {
  const imageTag = `v${version}-${Date.now()}`;
  const repoName = app.slug;
  const imageUri = `${env.ECR_REGISTRY}/${repoName}:${imageTag}`;

  logger.info('Building Docker image for ECR', { appId: app.id, imageUri });

  // Generate Dockerfile if not present in source
  // (currently unused but kept for parity with previous flow)
  generateDockerfile(app.runtime, app.port);

  try {
    await ensureRepo(repoName);
    await loginToEcr();

    const { stdout, stderr } = await execAsync(
      `DOCKER_BUILDKIT=1 docker build -t ${imageUri} ${sourceDir}`,
      { maxBuffer: 10 * 1024 * 1024 }
    );

    await execAsync(`docker push ${imageUri}`, { maxBuffer: 10 * 1024 * 1024 });

    logger.info('Image pushed to ECR', { appId: app.id, imageUri });
    return { imageUri, imageTag, buildLog: stdout + '\n' + stderr };
  } catch (error: any) {
    logger.error('Docker build/push failed', { appId: app.id, error: error.message });
    throw new Error(`Build failed: ${error.stderr || error.message}`);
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

async function ensureRepo(repoName: string): Promise<void> {
  try {
    await ecrClient.send(new DescribeRepositoriesCommand({ repositoryNames: [repoName] }));
  } catch (err: any) {
    if (err?.name === 'RepositoryNotFoundException') {
      await ecrClient.send(new CreateRepositoryCommand({ repositoryName: repoName }));
      logger.info('Created ECR repository', { repoName });
      return;
    }
    throw err;
  }
}

async function loginToEcr(): Promise<void> {
  const auth = await ecrClient.send(new GetAuthorizationTokenCommand({}));
  const data = auth.authorizationData?.[0];
  if (!data?.authorizationToken || !data.proxyEndpoint) {
    throw new Error('Failed to obtain ECR auth token');
  }

  const buff = Buffer.from(data.authorizationToken, 'base64').toString('utf-8');
  const [username, password] = buff.split(':');
  await execAsync(`docker login -u ${username} -p ${password} ${data.proxyEndpoint}`);
}

export { generateDockerfile };
