#!/bin/bash
set -euo pipefail

# Install cert-manager via Helm
echo "Installing cert-manager..."

helm repo add jetstack https://charts.jetstack.io --force-update
helm repo update

helm upgrade --install cert-manager jetstack/cert-manager \
  --namespace cert-manager \
  --create-namespace \
  --set crds.enabled=true \
  --set prometheus.enabled=false \
  --wait

echo "Waiting for cert-manager to be ready..."
kubectl wait --for=condition=Available deployment/cert-manager -n cert-manager --timeout=120s
kubectl wait --for=condition=Available deployment/cert-manager-webhook -n cert-manager --timeout=120s

echo "Applying ClusterIssuers..."
kubectl apply -f "$(dirname "$0")/cluster-issuer.yaml"

echo "cert-manager installed and configured."
