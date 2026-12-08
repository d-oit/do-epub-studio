import { describe, expect, it } from 'vitest';
import { checkReceipt, expectedAssets, FactsError } from '../release/release-identity.mjs';

const repo = 'd-oit/do-epub-studio';
const tag = 'v0.3.1';
const sha = '0123456789abcdef0123456789abcdef01234567';
const statusPath = `repos/${repo}/commits/${sha}/statuses`;
const releasePath = `repos/${repo}/releases/tags/${tag}`;
const commitPath = `repos/${repo}/commits/${tag}`;
const runPath = `repos/${repo}/actions/runs/42`;
const legacyRunsPath = `repos/${repo}/actions/workflows/release.yml/runs?head_sha=${sha}&event=push&per_page=100`;

function receiptFixtures({
  status = true,
  state = 'success',
  assets = expectedAssets(tag),
  runWorkflow = '.github/workflows/release.yml',
} = {}) {
  const records = new Map([
    [releasePath, { draft: false, assets: assets.map((name) => ({ name })) }],
    [commitPath, { sha }],
    [
      statusPath,
      status
        ? [
            {
              context: `release/verified/${tag}`,
              state,
              creator: { login: 'github-actions[bot]' },
              target_url: `https://github.com/${repo}/actions/runs/42`,
            },
          ]
        : [],
    ],
    [runPath, { conclusion: 'success', event: 'workflow_dispatch', path: runWorkflow }],
    [legacyRunsPath, { workflow_runs: [] }],
  ]);
  return { get: async (path) => records.get(path) ?? null };
}

describe('release-identity.mjs', () => {
  it('accepts a completed release only with exact assets and a successful release.yml receipt', async () => {
    expect(expectedAssets(tag).sort()).toEqual([
      'SHA256SUMS',
      'do-epub-studio-web.zip',
      'do-epub-studio-web.zip.sig',
      'sbom.cyclonedx.json',
      'sbom.cyclonedx.json.sig',
    ]);
    expect(await checkReceipt({ repo, tag, api: receiptFixtures() })).toBe(tag);
  });

  it('holds incomplete releases and a pending newer receipt', async () => {
    expect(
      await checkReceipt({ repo, tag, api: receiptFixtures({ assets: ['SHA256SUMS'] }) }),
    ).toBeNull();
    expect(
      await checkReceipt({ repo, tag, api: receiptFixtures({ state: 'pending' }) }),
    ).toBeNull();
    expect(await checkReceipt({ repo, tag, api: { get: async () => null } })).toBeNull();
  });

  it('accepts a legacy release only after a successful tag-triggered release workflow', async () => {
    const api = receiptFixtures({ status: false });
    const originalGet = api.get;
    api.get = async (path) => {
      if (path === legacyRunsPath) {
        return {
          workflow_runs: [
            {
              head_sha: sha,
              head_branch: tag,
              event: 'push',
              conclusion: 'success',
              path: '.github/workflows/release.yml',
            },
          ],
        };
      }
      return originalGet(path);
    };
    expect(await checkReceipt({ repo, tag, api })).toBe(tag);
  });

  it('fails closed on a receipt from another workflow or actor', async () => {
    await expect(
      checkReceipt({
        repo,
        tag,
        api: receiptFixtures({ runWorkflow: '.github/workflows/auto-release.yml' }),
      }),
    ).rejects.toThrow(/not release\.yml/);
    const api = receiptFixtures();
    const originalGet = api.get;
    api.get = async (path) => {
      const value = await originalGet(path);
      if (path === statusPath) {
        return [
          {
            context: `release/verified/${tag}`,
            state: 'success',
            creator: { login: 'maintainer' },
            target_url: `https://github.com/${repo}/actions/runs/42`,
          },
        ];
      }
      return value;
    };
    await expect(checkReceipt({ repo, tag, api })).rejects.toBeInstanceOf(FactsError);
  });

  it('rejects malformed repository names and release tags', async () => {
    await expect(checkReceipt({ repo: '../repo', tag, api: receiptFixtures() })).rejects.toThrow(
      /OWNER\/NAME/,
    );
    await expect(checkReceipt({ repo, tag: 'v0.3.1-rc1', api: receiptFixtures() })).rejects.toThrow(
      /vMAJOR/,
    );
  });
});
