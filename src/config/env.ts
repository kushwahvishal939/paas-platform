import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  // Server
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(8080),
  API_BASE_URL: z.string().default('http://localhost:8080'),

  // PostgreSQL
  DATABASE_URL: z.string(),

  // JWT
  JWT_SECRET: z.string().min(32),
  JWT_EXPIRES_IN: z.string().default('24h'),

  // GCP
  GCP_PROJECT_ID: z.string(),
  GCP_REGION: z.string().default('us-central1'),
  GCR_HOSTNAME: z.string().default('gcr.io'),

  // GKE
  GKE_CLUSTER_NAME: z.string(),
  GKE_CLUSTER_ZONE: z.string().default('us-central1-a'),

  // MongoDB Atlas
  MONGO_ATLAS_PUBLIC_KEY: z.string(),
  MONGO_ATLAS_PRIVATE_KEY: z.string(),
  MONGO_ATLAS_PROJECT_ID: z.string(),
  MONGO_ATLAS_CLUSTER_NAME: z.string().default('paas-shared'),

  // Cloudflare
  CLOUDFLARE_API_TOKEN: z.string(),
  CLOUDFLARE_ZONE_ID: z.string(),
  CLOUDFLARE_BASE_DOMAIN: z.string(),

  // Platform
  PLATFORM_NAMESPACE_PREFIX: z.string().default('app-'),
  PLATFORM_INGRESS_CLASS: z.string().default('nginx'),
  PLATFORM_TLS_ISSUER: z.string().default('letsencrypt-prod'),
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
  return result.data;
}

export const env = loadEnv();
