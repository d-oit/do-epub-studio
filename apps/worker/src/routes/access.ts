import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import type { Env } from '../lib/env';
import type { RequestContext } from '../lib/observability';
import {
  validateGrant,
  computeCapabilities,
  getGrantByBookAndSession,
  getGrantsBySession,
} from '../auth/password';
import { createSession, validateSession, revokeSession } from '../auth/session';
import { logAudit } from '../audit';
import { logRiskEvent, RISK_EVENTS } from '../audit/risk';
import { AccessRequestSchema } from '@do-epub-studio/shared';
import { ValidateQuerySchema } from '@do-epub-studio/schema';
import { checkRateLimitDO, deleteRateLimitKey } from '../lib/rate-limit-client';
import { apiError } from '../lib/api-error';
import { getClientIp, hashString } from '../lib/request-utils';
import { accessRecoveryRouter } from './access-recovery';

export const accessRouter = new Hono<{
  Bindings: Env;
  Variables: { requestContext: RequestContext };
}>();

accessRouter.route('/', accessRecoveryRouter);

accessRouter.post('/request', zValidator('json', AccessRequestSchema), async (c) => {
  const { bookSlug, email, password } = c.req.valid('json');
  if (!bookSlug) {
    return apiError(c, 400, 'MISSING_BOOK', 'Book slug is required');
  }
  const emailKey = email.toLowerCase();

  // Rate limit by email to prevent brute-force attacks (max 5 requests per minute)
  const rateLimit = await checkRateLimitDO(c.env, 'auth_access', emailKey, {
    maxRequests: 5,
    windowMs: 60_000,
  });

  if (!rateLimit.allowed) {
    return apiError(
      c,
      429,
      'TOO_MANY_REQUESTS',
      'Too many login attempts. Please try again later.',
    );
  }

  // Check account lockout (triggered after 5 consecutive failures; lasts 15 minutes)
  const lockoutCheck = await checkRateLimitDO(c.env, 'auth_lockout', emailKey, {
    maxRequests: 1,
    windowMs: 900_000,
  });

  if (!lockoutCheck.allowed) {
    // Observational lockout risk event (ADR-234 item 7): emit when the account
    // lockout path fires (423 ACCOUNT_LOCKED). Lockout semantics unchanged.
    await logRiskEvent(c.env, c.executionCtx, {
      kind: RISK_EVENTS.loginLocked,
      entityId: emailKey,
      entityType: 'user',
      payload: { account: emailKey, ipHash: await hashString(getClientIp(c)) },
    });
    const retryAfter = Math.ceil((lockoutCheck.resetAt - Date.now()) / 1000);
    return apiError(
      c,
      423,
      'ACCOUNT_LOCKED',
      'Account temporarily locked due to repeated failed login attempts. Please try again later.',
      { 'Retry-After': String(retryAfter) },
    );
  }

  const result = await validateGrant(c.env, bookSlug, emailKey, password);

  if (!result.valid || !result.grant || !result.book) {
    await logAudit(
      c.env,
      {
        entityType: 'session',
        entityId: bookSlug,
        action: 'access_denied',
        actorEmail: emailKey,
        payload: { reason: result.error },
      },
      c.executionCtx,
    );

    // Track consecutive failures; lock the account when the 5th failure occurs
    const failureCheck = await checkRateLimitDO(c.env, 'auth_failures', emailKey, {
      maxRequests: 5,
      windowMs: 900_000,
    });
    if (!failureCheck.allowed) {
      // 5th (or more) failure — write the lockout entry so the next attempt is blocked
      await checkRateLimitDO(c.env, 'auth_lockout', emailKey, {
        maxRequests: 1,
        windowMs: 900_000,
      });
    }

    return apiError(c, 401, 'ACCESS_DENIED', 'Access denied');
  }

  // Successful login — clear failure counter and any lingering lockout
  await Promise.all([
    deleteRateLimitKey(c.env, 'auth_failures', emailKey),
    deleteRateLimitKey(c.env, 'auth_lockout', emailKey),
  ]);

  const session = await createSession(c.env, result.book.id, emailKey);

  await logAudit(
    c.env,
    {
      entityType: 'session',
      entityId: result.book.id,
      action: 'access_granted',
      actorEmail: emailKey,
      payload: { grantId: result.grant.id },
    },
    c.executionCtx,
  );

  return c.json({
    ok: true,
    data: {
      sessionToken: session.token,
      expiresAt: session.expiresAt,
      book: {
        id: result.book.id,
        slug: result.book.slug,
        title: result.book.title,
        authorName: result.book.author_name,
        visibility: result.book.visibility,
        coverImageUrl: result.book.cover_image_url,
      },
      capabilities: computeCapabilities(result.grant),
    },
  });
});

accessRouter.post('/logout', async (c) => {
  const authHeader = c.req.header('Authorization');
  const token = authHeader?.replace('Bearer ', '') ?? '';

  await revokeSession(c.env, token);

  return c.json({ ok: true });
});

accessRouter.post('/refresh', async (c) => {
  const authHeader = c.req.header('Authorization');
  const token = authHeader?.replace('Bearer ', '') ?? '';

  const result = await validateSession(c.env, token);

  if (!result.valid || !result.session) {
    return apiError(c, 401, 'SESSION_INVALID', 'Invalid session');
  }

  if (!result.bookId) {
    return apiError(c, 401, 'SESSION_INVALID', 'Invalid session');
  }

  // Security: Verify the grant is still valid before refreshing
  const grant = await getGrantByBookAndSession(c.env, result.bookId, result.session.email);
  if (!grant || grant.revoked_at || (grant.expires_at && new Date(grant.expires_at) < new Date())) {
    return apiError(c, 403, 'ACCESS_DENIED', 'Access has been revoked or expired');
  }

  const newSession = await createSession(c.env, result.bookId, result.session.email);

  // Security: Implement token rotation by revoking the old session token
  await revokeSession(c.env, token);

  return c.json({
    ok: true,
    data: { sessionToken: newSession.token, expiresAt: newSession.expiresAt },
  });
});

accessRouter.get('/validate', zValidator('query', ValidateQuerySchema), async (c) => {
  const { bookId } = c.req.valid('query');

  const authHeader = c.req.header('Authorization');
  const token = authHeader?.replace('Bearer ', '') ?? '';

  const sessionResult = await validateSession(c.env, token);

  if (!sessionResult.valid || !sessionResult.session) {
    return apiError(c, 401, 'SESSION_INVALID', 'Invalid session');
  }

  const grant = await getGrantByBookAndSession(c.env, bookId, sessionResult.session.email);

  if (!grant || grant.revoked_at || (grant.expires_at && new Date(grant.expires_at) < new Date())) {
    return c.json({
      ok: true,
      data: {
        valid: false,
        grantId: '',
        canComment: false,
        canDownloadOffline: false,
      },
    });
  }

  return c.json({
    ok: true,
    data: {
      valid: true,
      grantId: grant.id,
      canComment: grant.comments_allowed === 1,
      canDownloadOffline: grant.offline_allowed === 1,
    },
  });
});

accessRouter.get('/validate-all', async (c) => {
  const authHeader = c.req.header('Authorization');
  const token = authHeader?.replace('Bearer ', '') ?? '';

  const sessionResult = await validateSession(c.env, token);

  if (!sessionResult.valid || !sessionResult.session) {
    return apiError(c, 401, 'SESSION_INVALID', 'Invalid session');
  }

  const grants = await getGrantsBySession(c.env, sessionResult.session.email);

  const now = new Date();
  const validGrantIds = grants
    .filter((g) => !g.revoked_at && (!g.expires_at || new Date(g.expires_at) > now))
    .map((g) => g.id);

  return c.json({
    ok: true,
    data: {
      grantIds: validGrantIds,
      revokedBookIds: grants
        .filter((g) => g.revoked_at || (g.expires_at && new Date(g.expires_at) <= now))
        .map((g) => g.book_id),
    },
  });
});
