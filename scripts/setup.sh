#!/bin/bash
set -euo pipefail

echo "=== PaaS Platform Setup ==="
echo ""

# Check prerequisites
command -v node >/dev/null 2>&1 || { echo "Node.js is required"; exit 1; }
command -v gcloud >/dev/null 2>&1 || { echo "gcloud CLI is required"; exit 1; }
command -v kubectl >/dev/null 2>&1 || { echo "kubectl is required"; exit 1; }
command -v terraform >/dev/null 2>&1 || { echo "terraform is required"; exit 1; }
command -v helm >/dev/null 2>&1 || { echo "helm is required"; exit 1; }

echo "All prerequisites found."
echo ""

# Step 1: Install dependencies
echo "1. Installing Node.js dependencies..."
npm ci

# Step 2: Copy env file
if [ ! -f .env ]; then
  echo "2. Creating .env from template..."
  cp .env.example .env
  echo "   ⚠️  Edit .env with your actual credentials before proceeding."
  echo "   Required credentials:"
  echo "     - DATABASE_URL (PostgreSQL connection string)"
  echo "     - JWT_SECRET (min 32 chars)"
  echo "     - GCP_PROJECT_ID"
  echo "     - MONGO_ATLAS_PUBLIC_KEY / PRIVATE_KEY / PROJECT_ID"
  echo "     - CLOUDFLARE_API_TOKEN / ZONE_ID / BASE_DOMAIN"
  exit 0
fi

# Step 3: Terraform
echo "3. Provisioning infrastructure with Terraform..."
cd terraform
cp terraform.tfvars.example terraform.tfvars 2>/dev/null || true
echo "   ⚠️  Edit terraform/terraform.tfvars with your project ID."
echo "   Then run:"
echo "     cd terraform && terraform init && terraform plan && terraform apply"
cd ..

# Step 4: Configure kubectl
echo "4. Configuring kubectl..."
source .env 2>/dev/null || true
gcloud container clusters get-credentials "${GKE_CLUSTER_NAME:-paas-cluster}" \
  --zone "${GKE_CLUSTER_ZONE:-us-central1-a}" \
  --project "${GCP_PROJECT_ID:-your-project}"

# Step 5: Install cluster components
echo "5. Installing ingress-nginx..."
helm repo add ingress-nginx https://kubernetes.github.io/ingress-nginx
helm repo update
helm upgrade --install ingress-nginx ingress-nginx/ingress-nginx \
  --namespace ingress-nginx --create-namespace \
  --set controller.publishService.enabled=true \
  --wait

echo "6. Installing cert-manager..."
bash k8s/cert-manager/install.sh

# Step 7: Run migrations
echo "7. Running database migrations..."
npm run migrate

echo ""
echo "=== Setup Complete ==="
echo ""
echo "Start the control plane:"
echo "  npm run dev     (development)"
echo "  npm start       (production)"
echo ""
echo "API will be available at http://localhost:8080"
