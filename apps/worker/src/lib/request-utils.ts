/**
 * Request-derived primitives shared across route modules. Single definitions
 * so IP hashing and client-IP extraction behave identically on every auth
 * surface (reader access, admin auth, demo).
 */

/** Best-effort client IP: Cloudflare edge header, then the first X-Forwarded-For hop. */
export function getClientIp(c: { req: { header(name: string): string | undefined } }): string {
  return (
    c.req.header('CF-Connecting-IP') ??
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown'
  );
}

/** Hex SHA-256 of a value, used to key per-IP rate limits without storing raw IPs. */
export async function hashString(value: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
