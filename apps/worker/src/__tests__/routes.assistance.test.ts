import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import {
  makeEnv,
  makeAuthContext,
  makePassThroughContext,
  mockQueryFirst,
  mockExecute,
  mockRequireAuth,
} from './fixtures';
import { app } from '../app';
import { assertBookAccess } from '../lib/tenant-isolation';
import { ASSISTANCE_MAX_PASSAGE_CHARS } from '@do-epub-studio/schema';
import { milestone } from '@do-epub-studio/reader-core/qualification';
import type * as qualificationModule from '@do-epub-studio/reader-core/qualification';
import { checkRateLimitDO } from '../lib/rate-limit-client';
import type * as rateLimitClient from '../lib/rate-limit-client';

vi.mock('../lib/tenant-isolation', () => ({
  parseLocatorRow: vi.fn(),
  assertBookAccess: vi.fn(),
}));

// The qualification gate decides dispatch availability; tests pin its status
// explicitly so the suite's meaning survives a real milestone flip.
vi.mock('@do-epub-studio/reader-core/qualification', async (importOriginal) => {
  const actual = await importOriginal<typeof qualificationModule>();
  return { ...actual, milestone: vi.fn(actual.milestone) };
});

const mockMilestone = vi.mocked(milestone);

/** Pins the cloud-provider milestone status for the current test. */
function pinCloudMilestone(status: 'met' | 'unmet'): void {
  mockMilestone.mockImplementation((id: string) => {
    if (id === 'cloud-provider') {
      return {
        id: 'cloud-provider',
        status,
        qualifiedAt: status === 'met' ? 'test' : null,
        categories: status === 'met' ? ['story', 'logic'] : [],
        notes: 'test pin',
      };
    }
    throw new Error(`unexpected milestone lookup: ${id}`);
  });
}

const mockAssertBookAccess = assertBookAccess as Mock;
const env = makeEnv();

vi.mock('../lib/rate-limit-client', async (importOriginal) => {
  const actual = await importOriginal<typeof rateLimitClient>();
  return { ...actual, checkRateLimitDO: vi.fn(actual.checkRateLimitDO) };
});

/** Creator assignment gate: the join selects the creator's user id. */
function seedAssignment() {
  mockQueryFirst.mockResolvedValueOnce({ userId: 'user-creator' });
}

const CREATOR_AUTH = () => makeAuthContext({ email: 'creator@example.com' });

describe('Assistance consent (Wave 4, AI-02)', () => {
  beforeEach(() => {
    // Queued once-mocks outlive clearAllMocks; hard-reset so a stale row from
    // another suite can never satisfy an assignment gate here.
    mockQueryFirst.mockReset();
    vi.clearAllMocks();
    pinCloudMilestone('unmet');
    mockAssertBookAccess.mockResolvedValue(null);
    vi.mocked(checkRateLimitDO).mockResolvedValue({
      allowed: true,
      remaining: 0,
      resetAt: 0,
    });
  });

  it('reports consent OFF and cloud unqualified by default', async () => {
    mockRequireAuth.mockResolvedValue(CREATOR_AUTH());
    seedAssignment();
    mockQueryFirst.mockResolvedValueOnce({ cloud_assistance_allowed: 0 });

    const res = await app.fetch(
      new Request('http://localhost/api/creator/books/book-1/assistance-consent', {
        headers: { Authorization: 'Bearer valid' },
      }),
      env,
      makePassThroughContext(),
    );

    expect(res.status).toBe(200);
    const payload: { data: { allowed: boolean; cloudQualified: boolean } } = await res.json();
    expect(payload.data.allowed).toBe(false);
    expect(payload.data.cloudQualified).toBe(false);
  });

  it('records consent for the assigned creator and still reports cloud unqualified', async () => {
    mockRequireAuth.mockResolvedValue(CREATOR_AUTH());
    seedAssignment();

    const res = await app.fetch(
      new Request('http://localhost/api/creator/books/book-1/assistance-consent', {
        method: 'PUT',
        body: JSON.stringify({ allowed: true }),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
      }),
      env,
      makePassThroughContext(),
    );

    expect(res.status).toBe(200);
    const payload: { data: { allowed: boolean; cloudQualified: boolean } } = await res.json();
    expect(payload.data.allowed).toBe(true);
    // Consent can never imply capability.
    expect(payload.data.cloudQualified).toBe(false);
    const update = mockExecute.mock.calls.find((args) =>
      String(args[1]).includes('cloud_assistance_allowed = ?'),
    );
    expect(update?.[2]).toEqual([1, 'book-1', 'user-creator']);
  });

  it('denies consent management to unassigned accounts (403)', async () => {
    mockRequireAuth.mockResolvedValue(CREATOR_AUTH());
    mockQueryFirst.mockResolvedValueOnce(null); // no assignment

    const res = await app.fetch(
      new Request('http://localhost/api/creator/books/book-1/assistance-consent', {
        method: 'PUT',
        body: JSON.stringify({ allowed: true }),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
      }),
      env,
      makePassThroughContext(),
    );

    expect(res.status).toBe(403);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('refuses dispatch with 501 even when consent is granted and confirmed, without reading book text', async () => {
    mockRequireAuth.mockResolvedValue(CREATOR_AUTH());
    seedAssignment();
    mockQueryFirst.mockResolvedValueOnce({ cloud_assistance_allowed: 1 });

    const res = await app.fetch(
      new Request('http://localhost/api/creator/books/book-1/assistance/dispatch', {
        method: 'POST',
        body: JSON.stringify({ consentConfirmed: true }),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
      }),
      env,
      makePassThroughContext(),
    );

    expect(res.status).toBe(501);
    const payload: { ok: boolean; error: { code: string } } = await res.json();
    expect(payload.ok).toBe(false);
    expect(payload.error.code).toBe('ASSISTANCE_NOT_CONFIGURED');

    // The refusal must not have loaded manuscript content: any query touching
    // chapter text or the entity tables would show up here.
    const statements = mockQueryFirst.mock.calls.map((args) => String(args[1]));
    expect(statements.some((sql) => sql.includes('editorial_feedback'))).toBe(false);
    expect(statements.some((sql) => sql.includes('book_files'))).toBe(false);
  });

  it('rejects dispatch without the per-dispatch confirmation (400)', async () => {
    mockRequireAuth.mockResolvedValue(CREATOR_AUTH());
    seedAssignment();

    const res = await app.fetch(
      new Request('http://localhost/api/creator/books/book-1/assistance/dispatch', {
        method: 'POST',
        body: JSON.stringify({}),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
      }),
      env,
      makePassThroughContext(),
    );

    expect(res.status).toBe(400);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('rejects dispatch when the per-dispatch confirmation is false (400)', async () => {
    mockRequireAuth.mockResolvedValue(CREATOR_AUTH());
    seedAssignment();

    const res = await app.fetch(
      new Request('http://localhost/api/creator/books/book-1/assistance/dispatch', {
        method: 'POST',
        body: JSON.stringify({ consentConfirmed: false }),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
      }),
      env,
      makePassThroughContext(),
    );

    expect(res.status).toBe(400);
  });

  it('enforces the dispatch budget on oversized passage payloads (400)', async () => {
    mockRequireAuth.mockResolvedValue(CREATOR_AUTH());
    seedAssignment();

    const res = await app.fetch(
      new Request('http://localhost/api/creator/books/book-1/assistance/dispatch', {
        method: 'POST',
        body: JSON.stringify({
          consentConfirmed: true,
          passages: ['x'.repeat(ASSISTANCE_MAX_PASSAGE_CHARS + 1)],
        }),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
      }),
      env,
      makePassThroughContext(),
    );

    expect(res.status).toBe(400);
  });

  it('rate-limits dispatch per book and creator (429)', async () => {
    vi.mocked(checkRateLimitDO).mockImplementation((_env, namespace) =>
      Promise.resolve({
        allowed: namespace !== 'assistance-dispatch',
        remaining: 0,
        resetAt: Date.now() + 60_000,
      }),
    );
    mockRequireAuth.mockResolvedValue(CREATOR_AUTH());
    seedAssignment();

    const res = await app.fetch(
      new Request('http://localhost/api/creator/books/book-1/assistance/dispatch', {
        method: 'POST',
        body: JSON.stringify({ consentConfirmed: true }),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
      }),
      env,
      makePassThroughContext(),
    );

    expect(res.status).toBe(429);
    const payload: { error: { code: string } } = await res.json();
    expect(payload.error.code).toBe('ASSISTANCE_RATE_LIMITED');
  });

  it('requires the stored book-level consent even with the dispatch confirmation (403)', async () => {
    mockRequireAuth.mockResolvedValue(CREATOR_AUTH());
    seedAssignment();
    mockQueryFirst.mockResolvedValueOnce({ cloud_assistance_allowed: 0 });

    const res = await app.fetch(
      new Request('http://localhost/api/creator/books/book-1/assistance/dispatch', {
        method: 'POST',
        body: JSON.stringify({ consentConfirmed: true }),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
      }),
      env,
      makePassThroughContext(),
    );

    expect(res.status).toBe(403);
    const payload: { error: { code: string } } = await res.json();
    expect(payload.error.code).toBe('ASSISTANCE_CONSENT_REQUIRED');
  });

  it('stays fail-closed at 501 even with provider config set, because qualification is unmet', async () => {
    mockRequireAuth.mockResolvedValue(CREATOR_AUTH());
    seedAssignment();
    mockQueryFirst.mockResolvedValueOnce({ cloud_assistance_allowed: 1 });

    const configuredEnv = {
      ...env,
      ASSISTANCE_CLOUD_PROVIDER: 'not-allowlisted-vendor',
      ASSISTANCE_CLOUD_API_KEY: 'key',
    };

    const res = await app.fetch(
      new Request('http://localhost/api/creator/books/book-1/assistance/dispatch', {
        method: 'POST',
        body: JSON.stringify({ consentConfirmed: true }),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
      }),
      configuredEnv,
      makePassThroughContext(),
    );

    expect(res.status).toBe(501);
    const payload: { error: { code: string } } = await res.json();
    expect(payload.error.code).toBe('ASSISTANCE_NOT_CONFIGURED');
  });

  it('refuses dispatch to unassigned accounts before doing anything else (403)', async () => {
    mockRequireAuth.mockResolvedValue(CREATOR_AUTH());
    mockQueryFirst.mockResolvedValueOnce(null);

    const res = await app.fetch(
      new Request('http://localhost/api/creator/books/book-1/assistance/dispatch', {
        method: 'POST',
        body: JSON.stringify({ consentConfirmed: true }),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
      }),
      env,
      makePassThroughContext(),
    );

    expect(res.status).toBe(403);
  });
});

describe('Cloud dispatch (GOAP-1436, qualified provider)', () => {
  /** Passages with a verbatim citable sentence. */
  const PASSAGES = [
    'Mara remembered the winter of the peace clearly. She had been thirty-two that January.',
  ];
  const MODEL_OUTPUT = {
    response:
      '[{"category":"logic","question":"Which age does Mara attribute to the peace?","uncertainty":"review_needed","spans":[{"chapter":"p0","quote":"She had been thirty-two that January."}]}]',
  };
  /** Fresh AI.run mock installed per test — no non-null assertions anywhere. */
  const runMock = vi.fn<(model: string, input: unknown) => Promise<unknown>>();

  function seedAllGates(): void {
    mockRequireAuth.mockResolvedValue(CREATOR_AUTH());
    seedAssignment();
    mockQueryFirst.mockResolvedValueOnce({ cloud_assistance_allowed: 1 });
    pinCloudMilestone('met');
  }

  function configuredEnv(): typeof env {
    return {
      ...env,
      ASSISTANCE_CLOUD_PROVIDER: 'cloudflare-workers-ai',
      ASSISTANCE_CLOUD_API_KEY: 'key',
    };
  }

  beforeEach(() => {
    mockQueryFirst.mockReset();
    vi.clearAllMocks();
    pinCloudMilestone('unmet');
    mockAssertBookAccess.mockResolvedValue(null);
    vi.mocked(checkRateLimitDO).mockResolvedValue({
      allowed: true,
      remaining: 0,
      resetAt: 0,
    });
    runMock.mockReset();
    env.AI = { run: runMock } as unknown as Ai;
  });

  it('dispatches grounded findings when every gate is open (200)', async () => {
    seedAllGates();
    runMock.mockResolvedValue(MODEL_OUTPUT);

    const res = await app.fetch(
      new Request('http://localhost/api/creator/books/book-1/assistance/dispatch', {
        method: 'POST',
        body: JSON.stringify({ consentConfirmed: true, passages: PASSAGES }),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
      }),
      configuredEnv(),
      makePassThroughContext(),
    );

    expect(res.status).toBe(200);
    const payload: {
      ok: boolean;
      data: {
        findings: Array<{
          category: string;
          explanation: string;
          spans: Array<{ passageIndex: number; quote: string }>;
        }>;
      };
    } = await res.json();
    expect(payload.ok).toBe(true);
    expect(payload.data.findings).toHaveLength(1);
    const finding = payload.data.findings[0];
    expect(finding?.category).toBe('logic');
    expect(finding?.spans[0]?.passageIndex).toBe(0);
    expect(finding?.spans[0]?.quote).toBe('She had been thirty-two that January.');
    // The prompt went to the binding with the numbered passages, not raw book rows.
    expect(runMock).toHaveBeenCalledTimes(1);
    const runArgs = runMock.mock.calls[0];
    expect(String(runArgs?.[0])).toContain('llama-3.3-70b-instruct');
    expect(JSON.stringify(runArgs?.[1])).toContain('thirty-two');
  });

  it('drops ungrounded quotes instead of returning them (200, empty findings)', async () => {
    seedAllGates();
    runMock.mockResolvedValue({
      response:
        '[{"category":"logic","question":"Which age is right?","uncertainty":"review_needed","spans":[{"chapter":"p0","quote":"The sky above the harbour was entirely green."}]}]',
    });

    const res = await app.fetch(
      new Request('http://localhost/api/creator/books/book-1/assistance/dispatch', {
        method: 'POST',
        body: JSON.stringify({ consentConfirmed: true, passages: PASSAGES }),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
      }),
      configuredEnv(),
      makePassThroughContext(),
    );

    expect(res.status).toBe(200);
    const payload: { ok: boolean; data: { findings: unknown[] } } = await res.json();
    expect(payload.ok).toBe(true);
    expect(payload.data.findings).toHaveLength(0);
  });

  it('refuses honestly at 502 when the provider draw fails, auditing no passage text', async () => {
    seedAllGates();
    runMock.mockRejectedValue(new Error('provider unavailable'));

    const res = await app.fetch(
      new Request('http://localhost/api/creator/books/book-1/assistance/dispatch', {
        method: 'POST',
        body: JSON.stringify({ consentConfirmed: true, passages: PASSAGES }),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
      }),
      configuredEnv(),
      makePassThroughContext(),
    );

    expect(res.status).toBe(502);
    const payload: { ok: boolean; error: { code: string } } = await res.json();
    expect(payload.ok).toBe(false);
    expect(payload.error.code).toBe('ASSISTANCE_CLOUD_UNAVAILABLE');
    // The refusal audit carries the reason only — never the manuscript text.
    const auditPayload = JSON.stringify(mockExecute.mock.calls);
    expect(auditPayload).not.toContain('thirty-two');
  });

  it('refuses honestly at 502 on unparseable model output', async () => {
    seedAllGates();
    runMock.mockResolvedValue({ response: 'I cannot comply in JSON.' });

    const res = await app.fetch(
      new Request('http://localhost/api/creator/books/book-1/assistance/dispatch', {
        method: 'POST',
        body: JSON.stringify({ consentConfirmed: true, passages: PASSAGES }),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
      }),
      configuredEnv(),
      makePassThroughContext(),
    );

    expect(res.status).toBe(502);
    const payload: { error: { code: string } } = await res.json();
    expect(payload.error.code).toBe('ASSISTANCE_CLOUD_UNAVAILABLE');
  });

  it('stays 501 when the deployment cannot bind Workers AI even with every gate open', async () => {
    seedAllGates();
    const unboundEnv = { ...configuredEnv(), AI: undefined };

    const res = await app.fetch(
      new Request('http://localhost/api/creator/books/book-1/assistance/dispatch', {
        method: 'POST',
        body: JSON.stringify({ consentConfirmed: true, passages: PASSAGES }),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid' },
      }),
      unboundEnv,
      makePassThroughContext(),
    );

    expect(res.status).toBe(501);
    const payload: { error: { code: string } } = await res.json();
    expect(payload.error.code).toBe('ASSISTANCE_NOT_CONFIGURED');
    expect(runMock).not.toHaveBeenCalled();
  });
});
