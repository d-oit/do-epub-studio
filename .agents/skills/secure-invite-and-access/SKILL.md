---
version: "1.0.0"
name: secure-invite-and-access
description: >
  Implement grants, Argon2id hashing, session revocation, and signed R2 URLs per ADR-004. Not for general Worker routing (use cloudflare-worker-api).
category: workflow
allowed-tools: Read Write Edit Grep Glob
license: MIT
---

# Skill: `secure-invite-and-access`

Purpose: enforce access-control rules (grants, passwords, sessions, signed URLs, audit) for `d.o.EPUB Studio`.

## When to run

- Working on `/api/access/*`, grant management, or session/token logic.
- Updating signed URL issuance/verification or audit logging.
- Investigating auth-related bugs or observability gaps.

## Inputs

- `plans/archive/004-adr-auth-and-access.md`
- `packages/shared/src/schemas.ts`
- Worker auth modules (`apps/worker/src/auth/*`)

## Workflow

1. **Re-read ADR** – confirm grant modes, capability flags, TTL expectations.
2. **Threat model** – identify enumeration risks, replay attacks, session leakage.
3. **Implement** – Argon2id hashing, session issuing/refresh/revoke, signed R2 URLs (<15 min TTL), `X-Trace-Id` logging.
4. **Audit** – log `grant_*`, `access_*`, `session_*` events w/ actor + trace.
5. **Responses** – return generic access-denied errors; never leak whether email exists.
6. **Tests** – add Vitest coverage for password validation, session expiry, signature validation, revocation flows.

## Checklist

- [ ] All auth endpoints validate payloads with Zod + capability checks.
- [ ] Sessions + signed URLs include expiry metadata and trace IDs.
- [ ] Logout/refresh revoke existing tokens.
- [ ] Audit rows created for create/update/revoke/grant usage.
- [ ] Rate limiting or abuse guard documented (even if stubbed now).

## Examples

### Grant Check

The `/api/access/request` handler validates the grant then clears failure counters on success (from `apps/worker/src/routes/access.ts`):

```ts
// 1. Rate-limit by email (5 req/60 s)
const rateLimit = await checkRateLimitDO(c.env, 'auth_access', emailKey,
  { maxRequests: 5, windowMs: 60_000 });
if (!rateLimit.allowed) return c.json({ ok: false,
  error: { code: 'TOO_MANY_REQUESTS', message: '...' } }, 429);

// 2. Validate grant (Argon2id password check + expiry + revocation)
const result = await validateGrant(c.env, bookSlug, emailKey, password);
if (!result.valid) { /* log audit, increment auth_failures counter */ }

// 3. On success: clear failure + lockout counters, create session
await Promise.all([
  deleteRateLimitKey(c.env, 'auth_failures', emailKey),
  deleteRateLimitKey(c.env, 'auth_lockout', emailKey),
]);
const session = await createSession(c.env, result.book.id, email);
return c.json({ ok: true, data: { sessionToken: session.token, ...capabilities } });
```

### Lockout

After 5 consecutive failures the `auth_lockout` namespace blocks the account for 15 minutes (from `apps/worker/src/routes/access.ts`):

```ts
// Check lockout before attempting credential validation
const lockoutCheck = await checkRateLimitDO(c.env, 'auth_lockout', emailKey,
  { maxRequests: 1, windowMs: 900_000 });
if (!lockoutCheck.allowed) {
  const retryAfter = Math.ceil((lockoutCheck.resetAt - Date.now()) / 1000);
  return c.json({ ok: false,
    error: { code: 'ACCOUNT_LOCKED', message: '...' } }, 423,
    { 'Retry-After': String(retryAfter) });
}

// On the 5th failure, write to auth_lockout so the next attempt is blocked
const failureCheck = await checkRateLimitDO(c.env, 'auth_failures', emailKey,
  { maxRequests: 5, windowMs: 900_000 });
if (!failureCheck.allowed) {
  await checkRateLimitDO(c.env, 'auth_lockout', emailKey,
    { maxRequests: 1, windowMs: 900_000 });
}
```

## Rationalizations

| Rationalization | Reality |
|-----------------|---------|
| "The lockout keeps blocking my manual testing, so I'll relax the failure cap" | The guard is 5 failures per 900 s, and the 5th writes the `auth_lockout` key for another 900 s; the handler answers 423 with a `Retry-After` header. Change the test client, not the constant. |
| "Returning 'email not found' makes auth debugging far easier" | Step 5: return generic access-denied errors and never reveal whether an email exists — enumeration is an explicit threat in the workflow's threat model. |
| "Sessions can be stateless, so revocation can wait for expiry" | Logout and refresh must revoke existing tokens, and session revocation is required on permission revocation per ADR-004. |
| "15-minute signed URLs cause refetches mid-chapter; make the TTL 24 h" | Signed R2 URLs must carry a TTL under 15 minutes with expiry metadata and an `X-Trace-Id`. |
| "A failed grant attempt doesn't need an audit row" | Step 4 logs `grant_*`, `access_*`, and `session_*` events with actor plus trace, and failures must also increment the `auth_failures` counter. |

## Red Flags

- [ ] A new `/api/access/*` handler parses the payload without Zod plus a capability check.
- [ ] Password comparison is not Argon2id (plaintext or fast hash such as SHA-256).
- [ ] A session or signed URL is issued without expiry metadata or an `X-Trace-Id` log.
- [ ] The `auth_lockout` check runs after credential validation, or the `auth_failures` / `auth_lockout` counters are not cleared on success.
- [ ] A grant/session mutation has no matching `grant_*`, `access_*`, or `session_*` audit row.
- [ ] The 5th-failure path returns 423 without a `Retry-After` header, or no rate-limit/abuse guard is documented for the endpoint.
