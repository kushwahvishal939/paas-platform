# PaaS Platform

Multi-tenant deployment platform. Users create apps, upload source code, add secrets, and deploy with one click. The platform builds Docker images, provisions databases, deploys to Kubernetes, configures DNS, and issues TLS certificates automatically.

## Architecture

```
┌─────────────┐     ┌──────────────────┐     ┌─────────────────┐
│   Client     │────▶│  Control Plane   │────▶│  Google Cloud   │
│   (API)      │     │  (Express/TS)    │     │  Build          │
└─────────────┘     └──────┬───────────┘     └────────┬────────┘
                           │                          │
                    ┌──────┴───────┐           ┌──────┴────────┐
                    │  PostgreSQL  │           │  GCR (images) │
                    │  (metadata)  │           └───────────────┘
                    └──────────────┘
                           │
              ┌────────────┼────────────┐
              ▼            ▼            ▼
        ┌──────────┐ ┌──────────┐ ┌──────────┐
        │   GKE    │ │ MongoDB  │ │Cloudflare│
        │(K8s pods)│ │  Atlas   │ │  (DNS)   │
        └──────────┘ └──────────┘ └──────────┘
```

## Deployment Flow

### First Deploy
1. Create Kubernetes namespace (isolated per app)
2. Provision MongoDB database via Atlas API
3. Store DB connection string in GCP Secret Manager
4. Build Docker image via Cloud Build
5. Push image to GCR
6. Create K8s Deployment + Service + Ingress
7. Create Cloudflare DNS record
8. TLS certificate auto-issued by cert-manager
9. Return public URL (`https://<app>.apps.yourdomain.com`)

### Redeploy
1. Build new image version
2. Merge new `.env` keys only — existing values are never overwritten
3. Rolling update (zero downtime)
4. Database and URL preserved

### Replace
1. Option to preserve or recreate database
2. Build and deploy new container
3. Switch traffic to new deployment
4. Clean up old resources

## Secret Merge Logic

On redeploy, secrets follow an additive-only merge:

```
For each key in new .env:
  if key exists in production → skip (preserve existing value)
  if key is new              → add to secret store
```

This prevents accidental overwrites of production credentials.

## Prerequisites

- Node.js 20+
- Google Cloud SDK (`gcloud`)
- `kubectl`
- Terraform 1.5+
- Helm 3
- A GCP project with billing enabled
- MongoDB Atlas account with API keys
- Cloudflare account with API token and a configured zone

## Setup

### 1. Infrastructure (Terraform)

```bash
cd terraform
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars with your GCP project ID

terraform init
terraform plan
terraform apply
```

This provisions:
- VPC with subnets
- GKE cluster with autoscaling node pool
- Cloud SQL PostgreSQL instance
- Service account with Workload Identity
- Required IAM bindings

### 2. Cluster Components

```bash
# Configure kubectl
gcloud container clusters get-credentials paas-cluster \
  --zone us-central1-a --project YOUR_PROJECT_ID

# Install ingress-nginx
helm repo add ingress-nginx https://kubernetes.github.io/ingress-nginx
helm upgrade --install ingress-nginx ingress-nginx/ingress-nginx \
  --namespace ingress-nginx --create-namespace \
  --set controller.publishService.enabled=true

# Install cert-manager + ClusterIssuers
bash k8s/cert-manager/install.sh
```

### 3. Control Plane

```bash
cp .env.example .env
# Fill in all values in .env

npm ci
npm run migrate
npm run dev
```

### 4. Deploy Control Plane to GKE

```bash
# Build and push
docker build -t gcr.io/YOUR_PROJECT/paas-control-plane:latest .
docker push gcr.io/YOUR_PROJECT/paas-control-plane:latest

# Create the control plane secret
kubectl create namespace paas-control-plane
kubectl create secret generic control-plane-env \
  --from-env-file=.env \
  -n paas-control-plane

# Apply manifests (replace PROJECT_ID in the YAML first)
kubectl apply -f k8s/control-plane-deployment.yaml
```

## API Reference

### Authentication

```
POST /api/auth/register   { email, password, role? }
POST /api/auth/login      { email, password }
```

### Apps

```
POST   /api/apps           { name, runtime, port? }
GET    /api/apps
GET    /api/apps/:id
DELETE /api/apps/:id
GET    /api/apps/:id/deployments
```

### Deployments

```
POST   /api/deploy/:appId/deploy    { sourceDir, envVars? }
POST   /api/deploy/:appId/redeploy  { sourceDir, envVars? }
POST   /api/deploy/:appId/replace   { sourceDir, envVars?, preserveDatabase? }
POST   /api/deploy/:appId/secrets   { envContent?, envVars? }
DELETE /api/deploy/:appId/teardown
```

### Health

```
GET /health                          (public, control plane health)
GET /api/monitoring/apps/:id/health  (app health check)
GET /api/monitoring/apps/:id/health/history
GET /api/monitoring/admin/health     (admin: all apps)
```

## Required Credentials

| Variable | Source | Purpose |
|----------|--------|---------|
| `DATABASE_URL` | Terraform output | Control plane metadata |
| `JWT_SECRET` | Generate (32+ chars) | API authentication |
| `AWS_ACCOUNT_ID` | AWS console | ECR registry naming |
| `AWS_REGION` | AWS console | Service region (ECR, Route53) |
| `ECR_REGISTRY` | Optional override | Custom ECR registry URI |
| `ROUTE53_HOSTED_ZONE_ID` | Route53 console | DNS automation |
| `BASE_DOMAIN` | Your domain (e.g., `apps.example.com`) | App subdomains |
| `MONGO_ATLAS_PUBLIC_KEY` | Atlas → Access Manager → API Keys | Database provisioning |
| `MONGO_ATLAS_PRIVATE_KEY` | Atlas → Access Manager → API Keys | Database provisioning |
| `MONGO_ATLAS_PROJECT_ID` | Atlas → Project Settings | Database provisioning |
| `ACM_CERT_ARN` | ACM | TLS cert for ALB (optional, else cert-manager issues) |

## Multi-Tenant Isolation

Each app is isolated through:
- **Kubernetes namespace**: Separate namespace per app
- **MongoDB database**: Dedicated database and user per app
- **Kubernetes secrets**: Per-namespace secret bundles
- **Network policies**: Calico policies prevent cross-namespace traffic
- **RBAC**: Users can only access their own apps

## Local Development

For local development without AWS:

1. Run PostgreSQL locally (Docker or native)
2. Set `DATABASE_URL` to local PostgreSQL
3. The K8s client will use your local kubeconfig
4. ECR push still requires AWS credentials + Docker; you can skip pushing by using a local registry if you adjust `ECR_REGISTRY`
5. MongoDB Atlas and Route53 require real credentials (no local substitute)
