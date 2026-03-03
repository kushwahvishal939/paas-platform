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
echo "     - AWS_ACCOUNT_ID / AWS_REGION"
echo "     - ECR_REGISTRY (optional override)"
echo "     - ROUTE53_HOSTED_ZONE_ID / BASE_DOMAIN"
echo "     - MONGO_ATLAS_PUBLIC_KEY / PRIVATE_KEY / PROJECT_ID"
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
echo "4. Configuring kubectl (EKS)..."
source .env 2>/dev/null || true
aws eks update-kubeconfig --name "${EKS_CLUSTER_NAME:-paas-cluster}" --region "${EKS_CLUSTER_REGION:-us-east-1}"

# Step 5: Install cluster components
echo "5. Installing AWS Load Balancer Controller..."
helm repo add eks https://aws.github.io/eks-charts
helm repo update
helm upgrade --install aws-load-balancer-controller eks/aws-load-balancer-controller \
  -n kube-system \
  --set clusterName=\"${EKS_CLUSTER_NAME:-paas-cluster}\" \
  --set serviceAccount.create=true \
  --set region=\"${EKS_CLUSTER_REGION:-us-east-1}\" \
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
