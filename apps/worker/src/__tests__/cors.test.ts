import { describe, it, expect, beforeEach } from 'vitest';
import worker from '../index';
import { TRACE_HEADER, SPAN_HEADER } from '@do-epub-studio/shared';
import type { Env } from '../lib/env';
import { makeEnv, makePassThroughContext } from './fixtures';

describe('CORS', () => {
  let env: Env;

  beforeEach(() => {
    env = makeEnv();
    env.APP_BASE_URL = 'https://app.example.com';
  });

  it('restricts Access-Control-Allow-Origin to APP_BASE_URL for non-matching origin', async () => {
    const request = new Request('https://api.example.com/api/books', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://malicious.com',
      },
    });

    const response = await worker.fetch(request, env, makePassThroughContext());
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(env.APP_BASE_URL);
  });

  it('allows Access-Control-Allow-Origin when it matches APP_BASE_URL', async () => {
    const request = new Request('https://api.example.com/api/books', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://app.example.com',
      },
    });

    const response = await worker.fetch(request, env, makePassThroughContext());
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example.com');
  });

  it('allows only the exact configured additional origin', async () => {
    env.CORS_ALLOWED_ORIGIN = 'https://do-epub-studio.onrender.com';

    const allowedResponse = await worker.fetch(
      new Request('https://api.example.com/api/books', {
        method: 'OPTIONS',
        headers: { Origin: 'https://do-epub-studio.onrender.com' },
      }),
      env,
      makePassThroughContext(),
    );
    expect(allowedResponse.headers.get('Access-Control-Allow-Origin')).toBe(
      'https://do-epub-studio.onrender.com',
    );

    const lookalikeResponse = await worker.fetch(
      new Request('https://api.example.com/api/books', {
        method: 'OPTIONS',
        headers: { Origin: 'https://do-epub-studio.onrender.com.attacker.example' },
      }),
      env,
      makePassThroughContext(),
    );
    expect(lookalikeResponse.headers.get('Access-Control-Allow-Origin')).toBe(env.APP_BASE_URL);
  });

  it('includes telemetry headers in Access-Control-Allow-Headers', async () => {
    const request = new Request('https://api.example.com/api/books', {
      method: 'OPTIONS',
    });

    const response = await worker.fetch(request, env, makePassThroughContext());
    const allowedHeaders = response.headers.get('Access-Control-Allow-Headers');
    expect(allowedHeaders).toContain(TRACE_HEADER);
    expect(allowedHeaders).toContain(SPAN_HEADER);
    expect(allowedHeaders).toContain('traceparent');
  });

  it('exposes trace headers via Access-Control-Expose-Headers', async () => {
    const request = new Request('https://api.example.com/api/books', {
      method: 'OPTIONS',
    });

    const response = await worker.fetch(request, env, makePassThroughContext());
    const exposeHeaders = response.headers.get('Access-Control-Expose-Headers');
    expect(exposeHeaders).toContain(TRACE_HEADER);
    expect(exposeHeaders).toContain(SPAN_HEADER);
    expect(exposeHeaders).toContain('traceparent');
  });

  it('sets Vary header to include Origin and Access-Control-Request-Headers', async () => {
    const request = new Request('https://api.example.com/api/books', {
      method: 'OPTIONS',
    });

    const response = await worker.fetch(request, env, makePassThroughContext());
    expect(response.headers.get('Vary')).toBe('Origin, Access-Control-Request-Headers');
  });

  it('fallbacks to APP_BASE_URL when no Origin header is present', async () => {
    const request = new Request('https://api.example.com/api/books', {
      method: 'OPTIONS',
    });

    const response = await worker.fetch(request, env, makePassThroughContext());
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(env.APP_BASE_URL);
  });

  it('sets Access-Control-Allow-Methods for OPTIONS preflight', async () => {
    const request = new Request('https://api.example.com/api/books', {
      method: 'OPTIONS',
      headers: { Origin: 'https://app.example.com' },
    });

    const response = await worker.fetch(request, env, makePassThroughContext());
    expect(response.headers.get('Access-Control-Allow-Methods')).toBe(
      'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    );
  });
});
