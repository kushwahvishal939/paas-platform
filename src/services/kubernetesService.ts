import * as k8s from '@kubernetes/client-node';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { App } from '../models/app';

let coreApi: k8s.CoreV1Api;
let appsApi: k8s.AppsV1Api;
let networkingApi: k8s.NetworkingV1Api;

export function initKubeClient(): void {
  const kc = new k8s.KubeConfig();

  if (env.NODE_ENV === 'production') {
    kc.loadFromCluster();
  } else {
    kc.loadFromDefault();
  }

  coreApi = kc.makeApiClient(k8s.CoreV1Api);
  appsApi = kc.makeApiClient(k8s.AppsV1Api);
  networkingApi = kc.makeApiClient(k8s.NetworkingV1Api);
}

// ─── Namespace ───────────────────────────────────────────────────────────────

export async function createNamespace(namespaceName: string, appId: string): Promise<void> {
  logger.info('Creating namespace', { namespaceName });

  const ns: k8s.V1Namespace = {
    metadata: {
      name: namespaceName,
      labels: {
        'paas.io/app-id': appId,
        'paas.io/managed-by': 'paas-control-plane',
      },
    },
  };

  try {
    await coreApi.createNamespace(ns);
  } catch (error: any) {
    if (error?.response?.statusCode === 409 || error?.statusCode === 409) {
      logger.warn('Namespace already exists', { namespaceName });
      return;
    }
    throw error;
  }
}

export async function deleteNamespace(namespaceName: string): Promise<void> {
  logger.info('Deleting namespace', { namespaceName });
  try {
    await coreApi.deleteNamespace(namespaceName);
  } catch (error: any) {
    if (error?.response?.statusCode === 404 || error?.statusCode === 404) return;
    throw error;
  }
}

// ─── Secrets ─────────────────────────────────────────────────────────────────

export async function createOrUpdateSecret(
  namespaceName: string,
  secretName: string,
  data: Record<string, string>
): Promise<void> {
  const encodedData: Record<string, string> = {};
  for (const [key, value] of Object.entries(data)) {
    encodedData[key] = Buffer.from(value).toString('base64');
  }

  const secret: k8s.V1Secret = {
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: {
      name: secretName,
      namespace: namespaceName,
      labels: {
        'paas.io/managed-by': 'paas-control-plane',
      },
    },
    type: 'Opaque',
    data: encodedData,
  };

  try {
    await coreApi.readNamespacedSecret(secretName, namespaceName);
    // Secret exists — replace it
    await coreApi.replaceNamespacedSecret(secretName, namespaceName, secret);
    logger.info('Secret updated', { namespaceName, secretName });
  } catch (error: any) {
    if (error?.response?.statusCode === 404 || error?.statusCode === 404) {
      await coreApi.createNamespacedSecret(namespaceName, secret);
      logger.info('Secret created', { namespaceName, secretName });
    } else {
      throw error;
    }
  }
}

export async function getSecretData(
  namespaceName: string,
  secretName: string
): Promise<Record<string, string> | null> {
  try {
    const { body: secret } = await coreApi.readNamespacedSecret(secretName, namespaceName);
    if (!secret.data) return null;

    const decoded: Record<string, string> = {};
    for (const [key, value] of Object.entries(secret.data)) {
      decoded[key] = Buffer.from(value as string, 'base64').toString('utf-8');
    }
    return decoded;
  } catch (error: any) {
    if (error?.response?.statusCode === 404 || error?.statusCode === 404) return null;
    throw error;
  }
}

// ─── Deployment ──────────────────────────────────────────────────────────────

export async function createOrUpdateDeployment(
  app: App,
  namespaceName: string,
  imageUri: string,
  secretName: string
): Promise<void> {
  const deploymentName = `${app.slug}-deployment`;

  const deployment: k8s.V1Deployment = {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: {
      name: deploymentName,
      namespace: namespaceName,
      labels: {
        app: app.slug,
        'paas.io/app-id': app.id,
      },
    },
    spec: {
      replicas: app.replicas,
      selector: {
        matchLabels: { app: app.slug },
      },
      strategy: {
        type: 'RollingUpdate',
        rollingUpdate: {
          maxUnavailable: 0 as any,
          maxSurge: 1 as any,
        },
      },
      template: {
        metadata: {
          labels: {
            app: app.slug,
            'paas.io/app-id': app.id,
          },
        },
        spec: {
          containers: [
            {
              name: app.slug,
              image: imageUri,
              ports: [{ containerPort: app.port }],
              envFrom: [
                {
                  secretRef: { name: secretName },
                },
              ],
              resources: {
                requests: {
                  cpu: '100m',
                  memory: '128Mi',
                },
                limits: {
                  cpu: app.cpu_limit,
                  memory: app.memory_limit,
                },
              },
              livenessProbe: {
                httpGet: {
                  path: '/health',
                  port: app.port as any,
                },
                initialDelaySeconds: 30,
                periodSeconds: 10,
                timeoutSeconds: 5,
                failureThreshold: 3,
              },
              readinessProbe: {
                httpGet: {
                  path: '/health',
                  port: app.port as any,
                },
                initialDelaySeconds: 5,
                periodSeconds: 5,
                timeoutSeconds: 3,
                failureThreshold: 3,
              },
            },
          ],
          affinity: {
            podAntiAffinity: {
              preferredDuringSchedulingIgnoredDuringExecution: [
                {
                  weight: 100,
                  podAffinityTerm: {
                    labelSelector: {
                      matchLabels: { app: app.slug },
                    },
                    topologyKey: 'kubernetes.io/hostname',
                  },
                },
              ],
            },
          },
        },
      },
    },
  };

  try {
    await appsApi.readNamespacedDeployment(deploymentName, namespaceName);
    await appsApi.replaceNamespacedDeployment(deploymentName, namespaceName, deployment);
    logger.info('Deployment updated', { deploymentName, imageUri });
  } catch (error: any) {
    if (error?.response?.statusCode === 404 || error?.statusCode === 404) {
      await appsApi.createNamespacedDeployment(namespaceName, deployment);
      logger.info('Deployment created', { deploymentName, imageUri });
    } else {
      throw error;
    }
  }
}

// ─── Service ─────────────────────────────────────────────────────────────────

export async function createService(
  app: App,
  namespaceName: string
): Promise<void> {
  const serviceName = `${app.slug}-svc`;

  const service: k8s.V1Service = {
    apiVersion: 'v1',
    kind: 'Service',
    metadata: {
      name: serviceName,
      namespace: namespaceName,
      labels: {
        app: app.slug,
        'paas.io/app-id': app.id,
      },
    },
    spec: {
      selector: { app: app.slug },
      ports: [
        {
          port: 80,
          targetPort: app.port as any,
          protocol: 'TCP',
        },
      ],
      type: 'ClusterIP',
    },
  };

  try {
    await coreApi.createNamespacedService(namespaceName, service);
    logger.info('Service created', { serviceName });
  } catch (error: any) {
    if (error?.response?.statusCode === 409 || error?.statusCode === 409) {
      logger.warn('Service already exists', { serviceName });
      return;
    }
    throw error;
  }
}

// ─── Ingress ─────────────────────────────────────────────────────────────────

export async function createIngress(
  app: App,
  namespaceName: string,
  hostname: string
): Promise<void> {
  const ingressName = `${app.slug}-ingress`;
  const serviceName = `${app.slug}-svc`;

  const baseAnnotations: Record<string, string> = {
    'kubernetes.io/ingress.class': env.PLATFORM_INGRESS_CLASS,
    'cert-manager.io/cluster-issuer': env.PLATFORM_TLS_ISSUER,
  };

  if (env.PLATFORM_INGRESS_CLASS === 'nginx') {
    baseAnnotations['nginx.ingress.kubernetes.io/proxy-body-size'] = '50m';
    baseAnnotations['nginx.ingress.kubernetes.io/proxy-read-timeout'] = '60';
  } else if (env.PLATFORM_INGRESS_CLASS === 'alb') {
    baseAnnotations['alb.ingress.kubernetes.io/scheme'] = 'internet-facing';
    baseAnnotations['alb.ingress.kubernetes.io/target-type'] = 'ip';
    baseAnnotations['alb.ingress.kubernetes.io/listen-ports'] = '[{"HTTP":80},{"HTTPS":443}]';
  }
  if (env.PLATFORM_INGRESS_CLASS === 'alb' && env.ACM_CERT_ARN) {
    baseAnnotations['alb.ingress.kubernetes.io/certificate-arn'] = env.ACM_CERT_ARN;
  }

  const ingress: k8s.V1Ingress = {
    apiVersion: 'networking.k8s.io/v1',
    kind: 'Ingress',
    metadata: {
      name: ingressName,
      namespace: namespaceName,
      labels: {
        app: app.slug,
        'paas.io/app-id': app.id,
      },
      annotations: baseAnnotations,
    },
    spec: {
      tls: [
        {
          hosts: [hostname],
          secretName: `${app.slug}-tls`,
        },
      ],
      rules: [
        {
          host: hostname,
          http: {
            paths: [
              {
                path: '/',
                pathType: 'Prefix',
                backend: {
                  service: {
                    name: serviceName,
                    port: { number: 80 },
                  },
                },
              },
            ],
          },
        },
      ],
    },
  };

  try {
    await networkingApi.createNamespacedIngress(namespaceName, ingress);
    logger.info('Ingress created', { ingressName, hostname });
  } catch (error: any) {
    if (error?.response?.statusCode === 409 || error?.statusCode === 409) {
      await networkingApi.replaceNamespacedIngress(ingressName, namespaceName, ingress);
      logger.info('Ingress updated', { ingressName, hostname });
    } else {
      throw error;
    }
  }
}

// ─── Status ──────────────────────────────────────────────────────────────────

export async function getDeploymentStatus(
  namespaceName: string,
  deploymentName: string
): Promise<{ ready: boolean; availableReplicas: number; totalReplicas: number }> {
  try {
    const { body: deployment } = await appsApi.readNamespacedDeployment(deploymentName, namespaceName);
    const status = deployment.status;
    return {
      ready: (status?.availableReplicas ?? 0) >= (status?.replicas ?? 1),
      availableReplicas: status?.availableReplicas ?? 0,
      totalReplicas: status?.replicas ?? 0,
    };
  } catch {
    return { ready: false, availableReplicas: 0, totalReplicas: 0 };
  }
}

/**
 * Wait for a deployment to become ready (all pods available).
 */
export async function waitForDeployment(
  namespaceName: string,
  deploymentName: string,
  timeoutMs = 300000
): Promise<boolean> {
  const start = Date.now();
  const pollInterval = 5000;

  while (Date.now() - start < timeoutMs) {
    const status = await getDeploymentStatus(namespaceName, deploymentName);
    if (status.ready) {
      logger.info('Deployment ready', { deploymentName, ...status });
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, pollInterval));
  }

  logger.warn('Deployment timed out waiting for ready state', { deploymentName });
  return false;
}

// ─── Ingress IP ──────────────────────────────────────────────────────────────

export async function getIngressExternalIp(): Promise<string> {
  try {
    const { body: service } = await coreApi.readNamespacedService(
      'ingress-nginx-controller',
      'ingress-nginx'
    );

    const ingress = service.status?.loadBalancer?.ingress?.[0];
    if (ingress?.ip) return ingress.ip;
    if (ingress?.hostname) return ingress.hostname;

    throw new Error('Ingress controller has no external IP');
  } catch (error: any) {
    logger.warn('Could not get ingress IP, using placeholder', { error: error.message });
    return '0.0.0.0';
  }
}

// ─── Cleanup ─────────────────────────────────────────────────────────────────

export async function deleteAppResources(_app: App, namespaceName: string): Promise<void> {
  await deleteNamespace(namespaceName);
}
