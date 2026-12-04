import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import type { Env } from '../lib/env';
import type { RequestContext } from '../lib/observability';
import { resolveRecoveryGrant } from '../auth/recovery-grant';
import { createSession } from '../auth/session';
import { computeCapabilities, getGrantByBookAndSession } from '../auth/password';
import {
  createResetToken,
  verifyResetToken,
  bumpResetTokenAttempt,
  claimResetToken,
  purgeExpiredTokensForAccount,
} from '../auth/reset';
import { logAudit } from '../audit';
import { logRiskEvent, RISK_EVENTS } from '../audit/risk';
import { RecoveryRequestSchema, RecoveryVerifySchema } from '@do-epub-studio/shared';
import { checkRateLimitDO } from '../lib/rate-limit-client';
import { queryFirst } from '../db/client';
import { createEmailTransport } from '../lib/email-transport';
import { apiError } from '../lib/api-error';
import { getClientIp, hashString } from '../lib/request-utils';

export const accessRecoveryRouter = new Hono<{
  Bindings: Env;
  Variables: { requestContext: RequestContext };
}>();

accessRecoveryRouter.post(
  '/recovery-request',
  zValidator('json', RecoveryRequestSchema),
  async (c) => {
    const { bookSlug, email } = c.req.valid('json');
    if (!bookSlug) {
      return apiError(c, 400, 'MISSING_BOOK', 'Book slug is required');
    }
    const emailKey = email.toLowerCase();
    const traceId = c.get('requestContext').traceId;
    // Pure-IP hash: the per-IP rate-limit key must not be salted by the target
    // email or it becomes per-IP-per-account and defeats the per-IP cap.
    const ipHash = await hashString(getClientIp(c));

    // Rate limit by email (max 3 per 5 min) + by IP to bound abuse (ADR-232).
    const accountRate = await checkRateLimitDO(c.env, 'auth_recovery', emailKey, {
      maxRequests: 3,
      windowMs: 300_000,
    });
    const ipRate = await checkRateLimitDO(c.env, 'auth_recovery_ip', ipHash, {
      maxRequests: 10,
      windowMs: 300_000,
    });

    if (!accountRate.allowed || !ipRate.allowed) {
      return apiError(
        c,
        429,
        'TOO_MANY_REQUESTS',
        'Too many recovery attempts. Please try again later.',
      );
    }

    const book = await queryFirst<{ id: string; slug: string }>(
      c.env,
      'SELECT id, slug FROM books WHERE slug = ?',
      [bookSlug],
    );

    if (book) {
      const grant = await getGrantByBookAndSession(c.env, book.id, emailKey);

      if (
        grant &&
        !grant.revoked_at &&
        (!grant.expires_at || new Date(grant.expires_at) > new Date())
      ) {
        await purgeExpiredTokensForAccount(c.env, { email: emailKey });

        const token = await createResetToken(c.env, {
          purpose: 'reader_magic_link',
          email: emailKey,
          ipHash,
          traceId,
          bookId: book.id,
        });
        const recoveryUrl = `${c.env.APP_BASE_URL}/login?book=${encodeURIComponent(book.slug)}&token=${encodeURIComponent(token)}`;

        const transport = createEmailTransport(c.env);
        // Fire-and-forget: don't let the response latency reveal account existence
        // (CWE-204 timing side channel); the send still always happens for eligible users.
        c.executionCtx.waitUntil(
          transport.send({
            to: emailKey,
            subject: 'Recover access to your book',
            text: `Click the link to recover access (valid for 30 minutes): ${recoveryUrl}`,
            html: `<p>Click <a href="${recoveryUrl}">here</a> to recover access to your book. This link expires in 30 minutes.</p>`,
            context: c.get('requestContext'),
          }),
        );

        await logAudit(
          c.env,
          {
            entityType: 'session',
            entityId: book.id,
            action: 'recovery_requested',
            actorEmail: emailKey,
            payload: { ipHash },
          },
          c.executionCtx,
        );
      }
    }

    // Always return success to prevent user enumeration
    return c.json({ ok: true });
  },
);

accessRecoveryRouter.post(
  '/verify-recovery',
  zValidator('json', RecoveryVerifySchema),
  async (c) => {
    const { token } = c.req.valid('json');
    const traceId = c.get('requestContext').traceId;

    // Per-IP rate limit on the verify path (ADR-232 parity with admin reset).
    const ipVerifyRate = await checkRateLimitDO(
      c.env,
      'auth_recovery_verify_ip',
      await hashString(getClientIp(c)),
      {
        maxRequests: 10,
        windowMs: 300_000,
      },
    );
    if (!ipVerifyRate.allowed) {
      return apiError(
        c,
        429,
        'TOO_MANY_REQUESTS',
        'Too many recovery attempts. Please try again later.',
      );
    }

    const verify = await verifyResetToken(c.env, token, 'reader_magic_link');

    if (!verify.ok) {
      const reason = verify.reason;
      await logAudit(
        c.env,
        {
          entityType: 'session',
          entityId: 'unknown',
          action: 'recovery_denied',
          payload: { reason: reason === 'used' ? 'replay' : reason, traceId },
        },
        c.executionCtx,
      );
      // Replaying an already-consumed reader magic link (ADR-234 item 7).
      if (verify.reason === 'used') {
        await logRiskEvent(c.env, c.executionCtx, {
          kind: RISK_EVENTS.tokenReplay,
          entityId: 'unknown',
          entityType: 'user',
          payload: { kind: 'password_reset', account: 'unknown' },
        });
      }
      return apiError(c, 401, 'INVALID_TOKEN', 'Invalid or expired recovery link');
    }

    await bumpResetTokenAttempt(c.env, verify.record.id);

    const grantedEmail = verify.record.email;
    if (!grantedEmail) {
      return apiError(c, 401, 'INVALID_TOKEN', 'Invalid or expired recovery link');
    }

    // Reader magic links bind to a specific book; the resolution helper owns the
    // lookup so the route only maps its outcome to an audit entry and a response.
    const recovery = await resolveRecoveryGrant(c.env, grantedEmail, verify.record.bookId);
    if (!recovery.ok) {
      await logAudit(
        c.env,
        {
          entityType: 'session',
          entityId: recovery.entityId,
          action: 'recovery_denied',
          payload: { reason: recovery.reason, traceId },
        },
        c.executionCtx,
      );
      return apiError(c, 401, 'ACCESS_DENIED', 'Access denied');
    }
    const { grant: activeGrant, targetBookId } = recovery.resolution;

    // Single-use: claim the token BEFORE issuing a session so concurrent requests
    // with the same captured link cannot mint multiple sessions (CWE-362).
    const claimed = await claimResetToken(c.env, verify.record.id);
    if (!claimed) {
      await logAudit(
        c.env,
        {
          entityType: 'session',
          entityId: grantedEmail,
          action: 'recovery_denied',
          payload: { reason: 'replay', traceId },
        },
        c.executionCtx,
      );
      // Concurrent single-use claim lost -> token reuse (ADR-234 item 7).
      await logRiskEvent(c.env, c.executionCtx, {
        kind: RISK_EVENTS.tokenReplay,
        entityId: grantedEmail,
        entityType: 'user',
        payload: { kind: 'password_reset', account: grantedEmail },
      });
      return apiError(c, 401, 'INVALID_TOKEN', 'Invalid or expired recovery link');
    }

    const book = await queryFirst<{
      id: string;
      slug: string;
      title: string;
      author_name: string | null;
      visibility: string;
      cover_image_url: string | null;
    }>(
      c.env,
      `SELECT id, slug, title, author_name, visibility, cover_image_url FROM books WHERE id = ?`,
      [targetBookId],
    );

    if (!book) {
      return apiError(c, 401, 'ACCESS_DENIED', 'Access denied');
    }

    const session = await createSession(c.env, book.id, grantedEmail);

    await logAudit(
      c.env,
      {
        entityType: 'session',
        entityId: book.id,
        action: 'access_granted',
        actorEmail: grantedEmail,
        payload: { grantId: activeGrant.id, method: 'magic_link' },
      },
      c.executionCtx,
    );

    return c.json({
      ok: true,
      data: {
        sessionToken: session.token,
        expiresAt: session.expiresAt,
        book: {
          id: book.id,
          slug: book.slug,
          title: book.title,
          authorName: book.author_name,
          visibility: book.visibility,
          coverImageUrl: book.cover_image_url,
        },
        capabilities: computeCapabilities(activeGrant),
      },
    });
  },
);
