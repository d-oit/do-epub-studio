import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Env } from '../lib/env';

const executeMock = vi.fn();
const queryAllMock = vi.fn();
const transactionMock = vi.fn();

vi.mock('../db/client', () => ({
  execute: (...args: unknown[]) => executeMock(...args),
  queryAll: (...args: unknown[]) => queryAllMock(...args),
  transaction: (...args: unknown[]) => transactionMock(...args),
}));

import {
  revokeAllAdminSessionsForUser,
  revokeAllReaderSessionsForEmail,
  revokeAllReaderSessionsForUser,
  listAdminSessionsForUser,
} from '../auth/admin-session-inventory';
import { cleanupAcceptanceRace } from '../auth/invitation-cleanup';

const stubEnv = {} as Env;

describe('admin-session-inventory', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('revokes all admin sessions for a user when no exception hash is passed', async () => {
    executeMock.mockResolvedValueOnce(undefined);
    await revokeAllAdminSessionsForUser(stubEnv, 'user-1');

    expect(executeMock).toHaveBeenCalledTimes(1);
    const [, sql, params] = executeMock.mock.calls[0] as [Env, string, unknown[]];
    expect(sql).toContain('UPDATE admin_sessions SET revoked_at');
    expect(sql).not.toContain('token_hash !=');
    expect(params).toEqual(['user-1']);
  });

  it('preserves the specified current session when exceptTokenHash is passed', async () => {
    executeMock.mockResolvedValueOnce(undefined);
    await revokeAllAdminSessionsForUser(stubEnv, 'user-1', { exceptTokenHash: 'keep-hash' });

    const [, sql, params] = executeMock.mock.calls[0] as [Env, string, unknown[]];
    expect(sql).toContain('token_hash != ?');
    expect(params).toEqual(['user-1', 'keep-hash']);
  });

  it('lowercases email when revoking all reader sessions for email', async () => {
    executeMock.mockResolvedValueOnce(undefined);
    await revokeAllReaderSessionsForEmail(stubEnv, 'Reader.Mixed@Example.COM');

    const [, sql, params] = executeMock.mock.calls[0] as [Env, string, unknown[]];
    expect(sql).toContain('UPDATE reader_sessions SET revoked_at');
    expect(params).toEqual(['reader.mixed@example.com']);
  });

  it('revokes all reader sessions by user id', async () => {
    executeMock.mockResolvedValueOnce(undefined);
    await revokeAllReaderSessionsForUser(stubEnv, 'user-42');

    const [, sql, params] = executeMock.mock.calls[0] as [Env, string, unknown[]];
    expect(sql).toContain('WHERE user_id = ? AND revoked_at IS NULL');
    expect(params).toEqual(['user-42']);
  });

  it('lists active admin sessions and marks only currentTokenHash as current', async () => {
    queryAllMock.mockResolvedValueOnce([
      {
        id: 'sess-1',
        created_at: '2026-11-01T00:00:00Z',
        last_used_at: '2026-11-29T00:00:00Z',
        expires_at: '2026-12-01T00:00:00Z',
        assurance_level: 'mfa',
        device_label_hash: 'dev-a',
        token_hash: 'current-hash',
      },
      {
        id: 'sess-2',
        created_at: '2026-11-02T00:00:00Z',
        last_used_at: '2026-11-28T00:00:00Z',
        expires_at: '2026-12-02T00:00:00Z',
        assurance_level: 'password',
        device_label_hash: null,
        token_hash: 'other-hash',
      },
    ]);

    const result = await listAdminSessionsForUser(stubEnv, 'user-1', 'current-hash');
    expect(result).toHaveLength(2);
    expect(result[0]?.current).toBe(true);
    expect(result[1]?.current).toBe(false);
    expect(result[0]).not.toHaveProperty('token_hash');
  });
});

describe('cleanupAcceptanceRace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('revokes grant, lowercased reader sessions, and invitation for reader role', async () => {
    transactionMock.mockResolvedValueOnce(undefined);
    await cleanupAcceptanceRace(
      stubEnv,
      { id: 'inv-1', book_id: 'book-1', email: 'MixedCase@Example.ORG', role: 'reader' },
      'user-1',
      'grant-1',
    );

    expect(transactionMock).toHaveBeenCalledTimes(1);
    const [, statements] = transactionMock.mock.calls[0] as [
      Env,
      Array<{ sql: string; args: unknown[] }>,
    ];
    expect(statements).toHaveLength(3);
    expect(statements[1]?.args).toEqual(['book-1', 'mixedcase@example.org']);
    expect(statements.some((s) => s.sql.includes('book_creators'))).toBe(false);
  });

  it('also deletes book_creators membership when cleaning up a creator invitation race', async () => {
    transactionMock.mockResolvedValueOnce(undefined);
    await cleanupAcceptanceRace(
      stubEnv,
      { id: 'inv-2', book_id: 'book-2', email: 'Creator@Example.ORG', role: 'creator' },
      'user-2',
      'grant-2',
    );

    const [, statements] = transactionMock.mock.calls[0] as [
      Env,
      Array<{ sql: string; args: unknown[] }>,
    ];
    expect(statements).toHaveLength(4);
    expect(statements[1]?.args).toEqual(['book-2', 'creator@example.org']);
    expect(statements[2]?.sql).toContain('DELETE FROM book_creators');
    expect(statements[2]?.args).toEqual(['book-2', 'user-2']);
  });
});
