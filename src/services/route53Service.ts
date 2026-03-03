import { ChangeResourceRecordSetsCommand, ListResourceRecordSetsCommand, Route53Client } from '@aws-sdk/client-route-53';
import { env } from '../config/env';
import { logger } from '../utils/logger';

const client = new Route53Client({ region: env.AWS_REGION });
const zoneId = env.ROUTE53_HOSTED_ZONE_ID;

interface RecordResult {
  recordName: string;
}

/**
 * Create or update a CNAME record pointing to the ingress hostname.
 */
export async function createDnsRecord(
  appSlug: string,
  ingressTarget: string
): Promise<RecordResult> {
  const recordName = `${appSlug}.${env.BASE_DOMAIN}.`;
  const isIp = /^[0-9.]+$/.test(ingressTarget);
  const type = isIp ? 'A' : 'CNAME';

  logger.info('Upserting Route53 record', { recordName, ingressTarget, type });

  await client.send(new ChangeResourceRecordSetsCommand({
    HostedZoneId: zoneId,
    ChangeBatch: {
      Changes: [
        {
          Action: 'UPSERT',
          ResourceRecordSet: {
            Name: recordName,
            Type: type,
            TTL: 60,
            ResourceRecords: [{ Value: ingressTarget }],
          },
        },
      ],
    },
  }));

  return { recordName };
}

export async function deleteDnsRecord(appSlug: string): Promise<void> {
  const recordName = `${appSlug}.${env.BASE_DOMAIN}.`;

  // Find existing record
  const existing = await client.send(new ListResourceRecordSetsCommand({
    HostedZoneId: zoneId,
    StartRecordName: recordName,
    StartRecordType: 'CNAME',
    MaxItems: 1,
  }));

  const record = existing.ResourceRecordSets?.[0];
  if (!record || record.Name !== recordName || record.Type !== 'CNAME') return;

  await client.send(new ChangeResourceRecordSetsCommand({
    HostedZoneId: zoneId,
    ChangeBatch: {
      Changes: [{
        Action: 'DELETE',
        ResourceRecordSet: record,
      }],
    },
  }));
}

export function getAppHostname(appSlug: string): string {
  return `${appSlug}.${env.BASE_DOMAIN}`;
}

export function getAppUrl(appSlug: string): string {
  return `https://${getAppHostname(appSlug)}`;
}
