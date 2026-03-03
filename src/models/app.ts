export interface App {
  id: string;
  name: string;
  slug: string;
  owner_id: string;
  runtime: 'nodejs' | 'python';
  status: AppStatus;
  namespace: string | null;
  mongo_database_name: string | null;
  mongo_cluster_id: string | null;
  public_url: string | null;
  cloudflare_record_id: string | null;
  current_image: string | null;
  current_image_tag: string | null;
  port: number;
  replicas: number;
  cpu_limit: string;
  memory_limit: string;
  created_at: Date;
  updated_at: Date;
}

export type AppStatus =
  | 'created'
  | 'building'
  | 'deploying'
  | 'running'
  | 'failed'
  | 'stopped'
  | 'replacing';

export interface Deployment {
  id: string;
  app_id: string;
  version: number;
  image_tag: string;
  deploy_type: 'first' | 'redeploy' | 'replace';
  status: DeploymentStatus;
  build_log: string | null;
  deploy_log: string | null;
  error_message: string | null;
  triggered_by: string | null;
  started_at: Date | null;
  completed_at: Date | null;
  created_at: Date;
}

export type DeploymentStatus =
  | 'pending'
  | 'building'
  | 'pushing'
  | 'deploying'
  | 'live'
  | 'failed'
  | 'rolled_back';

export interface AppSecret {
  id: string;
  app_id: string;
  key: string;
  secret_manager_name: string;
  secret_manager_version: string;
  created_at: Date;
  updated_at: Date;
}
