import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  // Server
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(8080),
  API_BASE_URL: z.string().default('http://localhost:8080'),

  // PostgreSQL (RDS)
  DATABASE_URL: z.string(),

  // JWT
  JWT_SECRET: z.string().min(32),
  JWT_EXPIRES_IN: z.string().default('24h'),

  // Cloud provider
  CLOUD_PROVIDER: z.enum(['aws', 'gcp']).default('aws'),

  // AWS
  AWS_REGION: z.string().default('us-east-1'),
  AWS_ACCOUNT_ID: z.string(),
  ECR_REGISTRY: z.string().default(''), // falls back to <account>.dkr.ecr.<region>.amazonaws.com
  ROUTE53_HOSTED_ZONE_ID: z.string(),
  BASE_DOMAIN: z.string(),

  // EKS
  EKS_CLUSTER_NAME: z.string(),
  EKS_CLUSTER_REGION: z.string().default('us-east-1'),

  // MongoDB Atlas (unchanged)
  MONGO_ATLAS_PUBLIC_KEY: z.string(),
  MONGO_ATLAS_PRIVATE_KEY: z.string(),
  MONGO_ATLAS_PROJECT_ID: z.string(),
  MONGO_ATLAS_CLUSTER_NAME: z.string().default('paas-shared'),

  // Platform
  PLATFORM_NAMESPACE_PREFIX: z.string().default('app-'),
  PLATFORM_INGRESS_CLASS: z.string().default('alb'),
  PLATFORM_TLS_ISSUER: z.string().default('letsencrypt-prod'),
  ACM_CERT_ARN: z.string().optional(),
});

export type Env = z.infer<typeof envSchema>;

function loadEnv(): Env {
  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    const missing = result.error.issues.map(
      (i) => `  ${i.path.join('.')}: ${i.message}`
    );
    console.error('Missing or invalid environment variables:\n' + missing.join('\n'));
    process.exit(1);
  }
  const env = result.data;

  if (!env.ECR_REGISTRY) {
    env.ECR_REGISTRY = `${env.AWS_ACCOUNT_ID}.dkr.ecr.${env.AWS_REGION}.amazonaws.com`;
  }

  return env;
}

export const env = loadEnv();
