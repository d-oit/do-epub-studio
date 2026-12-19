import type { Env } from '../lib/env';
import { queryFirst, transaction } from '../db/client';
import { logAudit } from '../audit';

/**
 * Account erasure (GDPR Art. 17 self-service deletion).
 *
 * Deletes every row keyed to the account by user id or lowercase email, then
 * the `users` row (whose ON DELETE CASCADE dependents go with it). Rows that
 * carry the email only as an audit-style actor reference are pseudonymised to
 * `erased:<userId>` instead of being deleted, so security and editorial
 * history stays intact without retaining the identity.
 *
 * Not covered here, by design:
 * - `audit_log.entity_id` / `payload_json` may still reference the account id
 *   (an opaque identifier, not an email).
 * - Rate-limiter Durable Object keys are keyed by email but live in DO
 *   storage, not D1, so they cannot be erased here; they expire with their
 *   short windows. The D1 fallback buckets are deleted.
 * - Telemetry events carry scrubbed fields only (no account identity).
 * - R2 objects belong to books, not accounts, and are untouched.
 * Backups and Sentry payloads are operator retention concerns.
 */

export interface ErasureTarget {
  userId: string;
  email: string;
}

export type ErasureResult =
  | { ok: true; deleted: Record<string, number> }
  | {
      ok: false;
      status: 403 | 404 | 409;
      code: 'DEMO_ACCOUNT_PROTECTED' | 'ACCOUNT_NOT_FOUND' | 'LAST_ADMIN';
      message: string;
    };

interface ErasureStatement {
  table: string;
  sql: string;
  args: (string | null)[];
}

/** Pseudonymous actor written over the erased email in audit-style tables. */
export function erasurePseudonym(userId: string): string {
  return `erased:${userId}`;
}

/**
 * Ordered, foreign-key-safe purge statements. Order matters: references
 * without an ON DELETE action are cleared before the `users` row is removed,
 * and user content goes before the row whose cascade depends on it.
 */
export function buildErasureStatements(
  userId: string,
  email: string,
  pseudonym = erasurePseudonym(userId),
): ErasureStatement[] {
  const lower = email.toLowerCase();
  return [
    // No-action references to users(id): clear before deleting the account.
    {
      table: 'book_access_grants',
      sql: 'UPDATE book_access_grants SET invited_by_user_id = NULL WHERE invited_by_user_id = ?',
      args: [userId],
    },
    {
      table: 'book_creators',
      sql: 'UPDATE book_creators SET assigned_by_user_id = NULL WHERE assigned_by_user_id = ?',
      args: [userId],
    },
    // Reader-owned content and control-plane rows.
    {
      table: 'book_access_grants',
      sql: 'DELETE FROM book_access_grants WHERE lower(email) = ?',
      args: [lower],
    },
    {
      table: 'book_invitations',
      sql: 'DELETE FROM book_invitations WHERE lower(email) = ?',
      args: [lower],
    },
    {
      table: 'reader_sessions',
      sql: 'DELETE FROM reader_sessions WHERE lower(email) = ? OR user_id = ?',
      args: [lower, userId],
    },
    {
      table: 'reading_progress',
      sql: 'DELETE FROM reading_progress WHERE lower(user_email) = ? OR user_id = ?',
      args: [lower, userId],
    },
    {
      table: 'reading_progress_mutations',
      sql: 'DELETE FROM reading_progress_mutations WHERE lower(user_email) = ?',
      args: [lower],
    },
    {
      table: 'bookmarks',
      sql: 'DELETE FROM bookmarks WHERE lower(user_email) = ? OR user_id = ?',
      args: [lower, userId],
    },
    {
      table: 'highlights',
      sql: 'DELETE FROM highlights WHERE lower(user_email) = ? OR user_id = ?',
      args: [lower, userId],
    },
    {
      // Notifications referencing these comments cascade via their FK.
      table: 'comments',
      sql: 'DELETE FROM comments WHERE lower(user_email) = ? OR user_id = ?',
      args: [lower, userId],
    },
    {
      table: 'reading_insights',
      sql: 'DELETE FROM reading_insights WHERE lower(user_email) = ? OR user_id = ?',
      args: [lower, userId],
    },
    {
      table: 'notifications',
      sql: 'DELETE FROM notifications WHERE lower(user_email) = ? OR user_id = ?',
      args: [lower, userId],
    },
    {
      table: 'sync_state',
      sql: 'DELETE FROM sync_state WHERE lower(user_email) = ? OR user_id = ?',
      args: [lower, userId],
    },
    {
      table: 'annotation_interchange_documents',
      sql: 'DELETE FROM annotation_interchange_documents WHERE lower(user_email) = ?',
      args: [lower],
    },
    {
      table: 'password_reset_tokens',
      sql: 'DELETE FROM password_reset_tokens WHERE lower(email) = ? OR user_id = ?',
      args: [lower, userId],
    },
    // Editorial content the account authored; replies/events cascade.
    {
      table: 'editorial_feedback',
      sql: 'DELETE FROM editorial_feedback WHERE lower(submitter_email) = ?',
      args: [lower],
    },
    // Remaining actor references become pseudonymous, not deleted.
    {
      table: 'feedback_replies',
      sql: 'UPDATE feedback_replies SET author_email = ? WHERE lower(author_email) = ?',
      args: [pseudonym, lower],
    },
    {
      table: 'feedback_events',
      sql: 'UPDATE feedback_events SET actor_email = ? WHERE lower(actor_email) = ?',
      args: [pseudonym, lower],
    },
    {
      table: 'audit_log',
      sql: 'UPDATE audit_log SET actor_email = ? WHERE lower(actor_email) = ?',
      args: [pseudonym, lower],
    },
    {
      // D1 fallback rate-limiter buckets are keyed `<namespace>:<email>`.
      // Escape LIKE metacharacters so `_` and `%` in an email match literally.
      table: 'rate_limit_buckets',
      sql: "DELETE FROM rate_limit_buckets WHERE lower(bucket_key) LIKE ? ESCAPE '\\'",
      args: [`%:${lower.replace(/[\\%_]/g, (c) => `\\${c}`)}`],
    },
    // Cascades admin_sessions, passkey_credentials, webauthn_challenges,
    // mfa_login_tickets, book_creators and user-scoped reset tokens; sets
    // book_invitations user references to NULL.
    { table: 'users', sql: 'DELETE FROM users WHERE id = ?', args: [userId] },
  ];
}

/**
 * Erase an account after guard checks. Returns an HTTP-free result the route
 * maps onto its envelope. The final audit entry is written after the
 * transaction, attributed to the pseudonym, never the erased email.
 */
export async function eraseAccount(
  env: Env,
  target: ErasureTarget,
  ctx?: { waitUntil: (promise: Promise<unknown>) => void },
): Promise<ErasureResult> {
  const user = await queryFirst<{
    id: string;
    email: string;
    global_role: string;
    created_by_demo: number;
  }>(env, 'SELECT id, email, global_role, created_by_demo FROM users WHERE id = ?', [
    target.userId,
  ]);

  if (!user) {
    return { ok: false, status: 404, code: 'ACCOUNT_NOT_FOUND', message: 'Account not found' };
  }
  if (user.created_by_demo === 1) {
    return {
      ok: false,
      status: 403,
      code: 'DEMO_ACCOUNT_PROTECTED',
      message: 'Demo accounts cannot be erased',
    };
  }
  if (user.global_role === 'admin') {
    const remaining = await queryFirst<{ cnt: number }>(
      env,
      `SELECT COUNT(*) AS cnt FROM users
        WHERE global_role = 'admin' AND id != ? AND disabled_at IS NULL`,
      [user.id],
    );
    if (Number(remaining?.cnt ?? 0) === 0) {
      return {
        ok: false,
        status: 409,
        code: 'LAST_ADMIN',
        message: 'The last administrator account cannot be erased',
      };
    }
  }

  const pseudonym = erasurePseudonym(user.id);
  const statements = buildErasureStatements(user.id, user.email, pseudonym);
  const results = await transaction(
    env,
    statements.map(({ sql, args }) => ({ sql, args })),
  );

  const deleted: Record<string, number> = {};
  statements.forEach((statement, index) => {
    const changes = Number(
      (results[index] as { meta?: { changes?: number } } | undefined)?.meta?.changes ?? 0,
    );
    deleted[statement.table] = (deleted[statement.table] ?? 0) + changes;
  });

  await logAudit(
    env,
    {
      entityType: 'user',
      entityId: user.id,
      action: 'erased',
      actorEmail: pseudonym,
      payload: { reason: 'account-erasure', tables: Object.keys(deleted).sort() },
    },
    ctx,
  );

  return { ok: true, deleted };
}
