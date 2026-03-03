/**
 * Convert an app name to a DNS-safe slug.
 * Used for Kubernetes namespaces, subdomains, and resource naming.
 */
export function toSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .substring(0, 63); // DNS label max length
}
