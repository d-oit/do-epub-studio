import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import type { Env } from '../lib/env';
import type { AuthContext } from '../auth/middleware';
import { queryFirst, execute } from '../db/client';
import { logAudit } from '../audit';
import { AssistanceConsentSchema, AssistanceDispatchSchema } from '@do-epub-studio/schema';
import { milestone } from '@do-epub-studio/reader-core/qualification';
import { readerAuth } from '../middleware/auth';
import { requireCreator, bookAccessGuard } from './creator-shared';
import { checkRateLimitDO, type RateLimitConfig } from '../lib/rate-limit-client';
import { resolveAssistanceProvider } from '../lib/assistance-provider';
import { dispatchCloudAssistance } from '../lib/cloud-assistance-client';

export const assistanceRouter = new Hono<{ Bindings: Env; Variables: { auth: AuthContext } }>();

// ── Wave 4 (AI-02): cloud assistance consent & dispatch gate ─────────────
//
// Consent is recorded per book + creator and defaults to OFF. Recording it must
// never enable dispatch: dispatch additionally requires the per-dispatch
// confirmation, a rate-limit slot, an allowlisted provider config AND the
// cloud-provider qualification milestone (ADR-999 D5). While any gate is
// closed the endpoint refuses without reading a single character of book text.

const DISPATCH_RATE_LIMIT: RateLimitConfig = { maxRequests: 10, windowMs: 60_000 };

assistanceRouter.get('/creator/books/:bookId/assistance-consent', readerAuth, async (c) => {
  const bookId = c.req.param('bookId');
  const auth = c.get('auth');

  const denied = await bookAccessGuard(c, bookId);
  if (denied) return denied;
  await requireCreator(c.env, auth, bookId);

  const row = await queryFirst<{ cloud_assistance_allowed: number }>(
    c.env,
    `SELECT bc.cloud_assistance_allowed AS cloud_assistance_allowed
       FROM book_creators bc JOIN users u ON u.id = bc.user_id
       WHERE bc.book_id = ? AND u.email = ?`,
    [bookId, auth.email],
  );

  return c.json({
    ok: true,
    data: {
      allowed: row?.cloud_assistance_allowed === 1,
      // Never configurable by hand: the qualification gate owns this fact.
      cloudQualified: milestone('cloud-provider').status === 'met',
    },
  });
});

assistanceRouter.put(
  '/creator/books/:bookId/assistance-consent',
  readerAuth,
  zValidator('json', AssistanceConsentSchema),
  async (c) => {
    const bookId = c.req.param('bookId');
    const auth = c.get('auth');

    const denied = await bookAccessGuard(c, bookId);
    if (denied) return denied;
    const { userId } = await requireCreator(c.env, auth, bookId);

    const body = c.req.valid('json');
    await execute(
      c.env,
      `UPDATE book_creators SET cloud_assistance_allowed = ? WHERE book_id = ? AND user_id = ?`,
      [body.allowed ? 1 : 0, bookId, userId],
    );
    await logAudit(
      c.env,
      {
        entityType: 'book-creator',
        entityId: `${bookId}:${userId}`,
        action: body.allowed ? 'cloud-assistance-allowed' : 'cloud-assistance-denied',
        actorEmail: auth.email,
        payload: { bookId },
      },
      c.executionCtx,
    );

    return c.json({
      ok: true,
      data: { allowed: body.allowed, cloudQualified: false },
    });
  },
);

assistanceRouter.post(
  '/creator/books/:bookId/assistance/dispatch',
  readerAuth,
  zValidator('json', AssistanceDispatchSchema),
  async (c) => {
    const bookId = c.req.param('bookId');
    const auth = c.get('auth');
    const body = c.req.valid('json');

    const denied = await bookAccessGuard(c, bookId);
    if (denied) return denied;
    await requireCreator(c.env, auth, bookId);

    const limit = await checkRateLimitDO(
      c.env,
      'assistance-dispatch',
      `${bookId}:${auth.email}`,
      DISPATCH_RATE_LIMIT,
    );
    if (!limit.allowed) {
      await logAudit(
        c.env,
        {
          entityType: 'editorial-feedback',
          entityId: bookId,
          action: 'assistance-dispatch-rate-limited',
          actorEmail: auth.email,
          payload: { bookId },
        },
        c.executionCtx,
      );
      return c.json(
        {
          ok: false,
          error: {
            code: 'ASSISTANCE_RATE_LIMITED',
            message: 'Too many dispatch requests; retry later.',
          },
        },
        429,
      );
    }

    // The per-dispatch confirmation is a schema-level literal(true): a request
    // without it never reaches this handler, so the stored book-level flag
    // alone cannot authorize a send.

    const consentRow = await queryFirst<{ cloud_assistance_allowed: number }>(
      c.env,
      `SELECT bc.cloud_assistance_allowed AS cloud_assistance_allowed
         FROM book_creators bc JOIN users u ON u.id = bc.user_id
         WHERE bc.book_id = ? AND u.email = ?`,
      [bookId, auth.email],
    );
    if (consentRow?.cloud_assistance_allowed !== 1) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'ASSISTANCE_CONSENT_REQUIRED',
            message: 'Cloud assistance is not allowed for this book.',
          },
        },
        403,
      );
    }

    const provider = resolveAssistanceProvider(c.env);
    const qualified = milestone('cloud-provider').status === 'met';
    if (!provider || !qualified) {
      await logAudit(
        c.env,
        {
          entityType: 'editorial-feedback',
          entityId: bookId,
          action: 'assistance-dispatch-refused',
          actorEmail: auth.email,
          payload: {
            bookId,
            reason: provider ? 'cloud_not_qualified' : 'cloud_not_configured',
          },
        },
        c.executionCtx,
      );
      return c.json(
        {
          ok: false,
          error: {
            code: 'ASSISTANCE_NOT_CONFIGURED',
            message: 'No qualified cloud provider is configured; dispatch is disabled.',
          },
        },
        501,
      );
    }

    // Both gates are open: dispatch the creator-selected passages to the
    // allowlisted, qualified provider (ADR-999 D5). Findings are
    // grounding-checked inside the client before they leave the Worker;
    // provider failures are honest refusals, never fabricated results.
    if (!c.env.AI) {
      // Pages Function deployments cannot bind Workers AI — same relaxation
      // as EMAIL_SEND. Absence of the binding fails closed.
      await logAudit(
        c.env,
        {
          entityType: 'editorial-feedback',
          entityId: bookId,
          action: 'assistance-dispatch-refused',
          actorEmail: auth.email,
          payload: { bookId, reason: 'cloud_binding_missing', provider: provider.provider },
        },
        c.executionCtx,
      );
      return c.json(
        {
          ok: false,
          error: {
            code: 'ASSISTANCE_NOT_CONFIGURED',
            message: 'No cloud provider binding is configured; dispatch is disabled.',
          },
        },
        501,
      );
    }
    const outcome = await dispatchCloudAssistance(c.env.AI, body.passages ?? []);
    if (outcome.status === 'ok' || outcome.status === 'no_supported_findings') {
      return c.json({
        ok: true,
        data: { findings: outcome.status === 'ok' ? outcome.findings : [] },
      });
    }
    await logAudit(
      c.env,
      {
        entityType: 'editorial-feedback',
        entityId: bookId,
        action: 'assistance-dispatch-refused',
        actorEmail: auth.email,
        payload: { bookId, reason: outcome.reason, provider: provider.provider },
      },
      c.executionCtx,
    );
    return c.json(
      {
        ok: false,
        error: {
          code: 'ASSISTANCE_CLOUD_UNAVAILABLE',
          message: 'The cloud review did not complete; nothing was fabricated.',
        },
      },
      502,
    );
  },
);
