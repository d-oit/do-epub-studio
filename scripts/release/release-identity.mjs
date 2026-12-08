#!/usr/bin/env node
/**
 * Read-only GitHub release completion proof for auto-release orchestration.
 *
 * `receipt` prints the tag only when its GitHub Release has the exact expected
 * assets and its latest release/verified/<tag> status names a successful run of
 * this release.yml. For releases created before receipts existed, a successful
 * tag-triggered release.yml run plus the exact asset set is accepted as the
 * legacy proof. An empty successful result means the release is proved
 * incomplete; API/auth/shape errors exit 2 so callers cannot guess.
 */
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';

const TAG_RE = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const STATUS_PREFIX = 'release/verified/';
const VERIFIED_BY = 'github-actions[bot]';
const RELEASE_WORKFLOW = 'release.yml';

export class FactsError extends Error {}

export function expectedAssets(tag) {
  if (!TAG_RE.test(tag))
    throw new FactsError(`tag ${JSON.stringify(tag)} is not vMAJOR.MINOR.PATCH`);
  return [
    'SHA256SUMS',
    'do-epub-studio-web.zip',
    'do-epub-studio-web.zip.sig',
    'sbom.cyclonedx.json',
    'sbom.cyclonedx.json.sig',
  ];
}

function validateRepo(repo) {
  const parts = typeof repo === 'string' ? repo.split('/') : [];
  if (
    parts.length !== 2 ||
    parts.some((part) => !part || part === '.' || part === '..' || !/^[A-Za-z0-9_.-]+$/.test(part))
  ) {
    throw new FactsError(`repository ${JSON.stringify(repo)} is not OWNER/NAME`);
  }
}

function workflowName(path) {
  return typeof path === 'string' ? path.split('@', 1)[0].split('/').at(-1) : '';
}

function runIdFromTarget(target, repo) {
  if (typeof target !== 'string') throw new FactsError('completion status has no target_url');
  let url;
  try {
    url = new URL(target);
  } catch (error) {
    throw new FactsError(`completion status target_url is invalid: ${error.message}`);
  }
  const prefix = `/${repo}/actions/runs/`;
  const id = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : '';
  if (url.protocol !== 'https:' || !/^\d+$/.test(id) || url.search || url.hash) {
    throw new FactsError(
      `completion status targets ${JSON.stringify(target)}, not a run of ${repo}`,
    );
  }
  const server = process.env.GITHUB_SERVER_URL;
  if (server && new URL(server).host !== url.host) {
    throw new FactsError(`completion status targets ${url.host}, not ${new URL(server).host}`);
  }
  return id;
}

function exactAssetSet(release, tag) {
  if (!Array.isArray(release.assets)) throw new FactsError(`release ${tag} has no assets array`);
  const names = release.assets.map((asset) => {
    if (!asset || typeof asset.name !== 'string')
      throw new FactsError(`release ${tag} has a malformed asset entry`);
    return asset.name;
  });
  const expected = expectedAssets(tag);
  return names.length === expected.length && expected.every((name) => names.includes(name));
}

function validateRunsResponse(response, label) {
  if (!response || !Array.isArray(response.workflow_runs)) {
    throw new FactsError(`${label} response has no workflow_runs array`);
  }
  return response.workflow_runs;
}

export async function checkReceipt({ repo, tag, api }) {
  validateRepo(repo);
  if (!TAG_RE.test(tag))
    throw new FactsError(`tag ${JSON.stringify(tag)} is not vMAJOR.MINOR.PATCH`);

  const release = await api.get(`repos/${repo}/releases/tags/${encodeURIComponent(tag)}`);
  if (!release || release.draft === true || !exactAssetSet(release, tag)) return null;

  const commit = await api.get(`repos/${repo}/commits/${encodeURIComponent(tag)}`);
  const sha = commit?.sha;
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) {
    throw new FactsError(`release tag ${tag} did not resolve to a full commit SHA`);
  }
  const statusContext = `${STATUS_PREFIX}${tag}`;
  const statuses = await api.get(`repos/${repo}/commits/${sha}/statuses`);
  if (statuses !== null && !Array.isArray(statuses)) {
    throw new FactsError(`statuses for ${tag} are not a JSON array`);
  }
  const matching = (statuses || []).filter((entry) => entry?.context === statusContext);
  if (matching.length > 0) {
    const status = matching[0];
    if (status.creator?.login !== VERIFIED_BY) {
      throw new FactsError(`status ${statusContext} was not created by ${VERIFIED_BY}`);
    }
    if (status.state !== 'success') return null;
    const runId = runIdFromTarget(status.target_url, repo);
    const run = await api.get(`repos/${repo}/actions/runs/${runId}`);
    if (!run) throw new FactsError(`completion status names missing workflow run ${runId}`);
    if (run.conclusion !== 'success') return null;
    if (workflowName(run.path) !== RELEASE_WORKFLOW) {
      throw new FactsError(
        `status ${statusContext} targets ${JSON.stringify(run.path)}, not ${RELEASE_WORKFLOW}`,
      );
    }
    if (!['push', 'workflow_dispatch'].includes(run.event)) {
      throw new FactsError(
        `release run ${runId} has unexpected event ${JSON.stringify(run.event)}`,
      );
    }
    return tag;
  }

  // Compatibility for releases published before the completion-status contract
  // was installed: the old workflow's successful conclusion ran checksum and
  // provenance verification after uploading the exact five expected assets.
  const legacy = await api.get(
    `repos/${repo}/actions/workflows/${RELEASE_WORKFLOW}/runs?head_sha=${sha}&event=push&per_page=100`,
  );
  const runs = legacy === null ? [] : validateRunsResponse(legacy, `${RELEASE_WORKFLOW} runs`);
  const completed = runs.some(
    (run) =>
      run?.head_sha === sha &&
      run?.head_branch === tag &&
      run?.event === 'push' &&
      run?.conclusion === 'success' &&
      workflowName(run?.path) === RELEASE_WORKFLOW,
  );
  return completed ? tag : null;
}

function createApi() {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!token) throw new FactsError('GH_TOKEN or GITHUB_TOKEN is required');
  const server = process.env.GITHUB_API_URL || 'https://api.github.com';
  const base = `${server.replace(/\/$/, '')}/`;
  return {
    async get(path) {
      const response = await fetch(new URL(path, base), {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28',
        },
      });
      if (response.status === 404) return null;
      if (!response.ok) {
        throw new FactsError(
          `GitHub API ${path} failed with HTTP ${response.status}: ${await response.text()}`,
        );
      }
      try {
        return await response.json();
      } catch (error) {
        throw new FactsError(`GitHub API ${path} returned invalid JSON: ${error.message}`);
      }
    },
  };
}

export async function main(argv = process.argv.slice(2)) {
  const [command = '', ...args] = argv;
  const { values } = parseArgs({
    args,
    strict: true,
    options: {
      repo: { type: 'string' },
      tag: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    process.stdout.write('usage: release-identity.mjs receipt --repo OWNER/NAME --tag vX.Y.Z\n');
    return 0;
  }
  if (command !== 'receipt' || !values.repo || !values.tag) {
    throw new FactsError('usage: release-identity.mjs receipt --repo OWNER/NAME --tag vX.Y.Z');
  }
  const tag = await checkReceipt({ repo: values.repo, tag: values.tag, api: createApi() });
  if (tag) process.stdout.write(`${tag}\n`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(`release-identity: ${error.message}`);
      process.exitCode = 2;
    });
}
