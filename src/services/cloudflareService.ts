import { env } from '../config/env';
import { logger } from '../utils/logger';

const CF_API_BASE = 'https://api.cloudflare.com/client/v4';

interface CloudflareResponse<T> {
  success: boolean;
  errors: Array<{ code: number; message: string }>;
  result: T;
}

interface DnsRecord {
  id: string;
  type: string;
  name: string;
  content: string;
  proxied: boolean;
  ttl: number;
}

async function cfRequest<T>(
  method: string,
  path: string,
  body?: object
): Promise<T> {
  const response = await fetch(`${CF_API_BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const data = (await response.json()) as CloudflareResponse<T>;

  if (!data.success) {
    const errors = data.errors.map((e) => `${e.code}: ${e.message}`).join(', ');
    throw new Error(`Cloudflare API error: ${errors}`);
  }

  return data.result;
}

/**
 * Create a CNAME DNS record pointing the app subdomain to the ingress load balancer.
 * Returns the Cloudflare record ID for later management.
 */
export async function createDnsRecord(
  appSlug: string,
  ingressIp: string
): Promise<{ recordId: string; hostname: string }> {
  const hostname = `${appSlug}.${env.CLOUDFLARE_BASE_DOMAIN}`;
  const zoneId = env.CLOUDFLARE_ZONE_ID;

  logger.info('Creating DNS record', { hostname, ingressIp });

  // Check if record already exists
  const existing = await cfRequest<DnsRecord[]>(
    'GET',
    `/zones/${zoneId}/dns_records?name=${hostname}&type=A`
  );

  if (existing.length > 0) {
    // Update existing record
    const record = await cfRequest<DnsRecord>(
      'PATCH',
      `/zones/${zoneId}/dns_records/${existing[0].id}`,
      {
        type: 'A',
        name: hostname,
        content: ingressIp,
        proxied: true,
        ttl: 1, // Auto TTL when proxied
      }
    );

    logger.info('DNS record updated', { hostname, recordId: record.id });
    return { recordId: record.id, hostname };
  }

  // Create new record
  const record = await cfRequest<DnsRecord>(
    'POST',
    `/zones/${zoneId}/dns_records`,
    {
      type: 'A',
      name: appSlug,
      content: ingressIp,
      proxied: true,
      ttl: 1,
    }
  );

  logger.info('DNS record created', { hostname, recordId: record.id });
  return { recordId: record.id, hostname };
}

/**
 * Create a CNAME record (alternative to A record when using hostname-based ingress).
 */
export async function createCnameRecord(
  appSlug: string,
  target: string
): Promise<{ recordId: string; hostname: string }> {
  const hostname = `${appSlug}.${env.CLOUDFLARE_BASE_DOMAIN}`;
  const zoneId = env.CLOUDFLARE_ZONE_ID;

  const record = await cfRequest<DnsRecord>(
    'POST',
    `/zones/${zoneId}/dns_records`,
    {
      type: 'CNAME',
      name: appSlug,
      content: target,
      proxied: true,
      ttl: 1,
    }
  );

  logger.info('CNAME record created', { hostname, target, recordId: record.id });
  return { recordId: record.id, hostname };
}

/**
 * Delete a DNS record by its Cloudflare record ID.
 */
export async function deleteDnsRecord(recordId: string): Promise<void> {
  const zoneId = env.CLOUDFLARE_ZONE_ID;

  logger.info('Deleting DNS record', { recordId });

  try {
    await cfRequest('DELETE', `/zones/${zoneId}/dns_records/${recordId}`);
  } catch (error: any) {
    // Ignore if already deleted
    if (!error.message.includes('81044')) {
      throw error;
    }
  }
}

/**
 * Get the public hostname for an app.
 */
export function getAppHostname(appSlug: string): string {
  return `${appSlug}.${env.CLOUDFLARE_BASE_DOMAIN}`;
}

/**
 * Get the public URL for an app.
 */
export function getAppUrl(appSlug: string): string {
  return `https://${getAppHostname(appSlug)}`;
}
