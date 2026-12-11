import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { test, expect, type Page } from '@playwright/test';
import { encryptJSON } from '../web/src/lib/offline/crypto';
import { OFFLINE_DB_NAME, OFFLINE_DB_VERSION } from '../web/src/lib/offline/idb-schema';
import { bookCacheName, STAGING_CACHE_PREFIX } from '../web/src/lib/offline/ownership';
import { waitForServiceWorkerActivation } from './fixtures';

const DB_NAME = OFFLINE_DB_NAME;
const DB_VERSION = OFFLINE_DB_VERSION;
const BOOK_ID = 'service-worker-update-book';
const ATTEMPT_ID = 'verified-update-attempt';
const SESSION_TOKEN = 'service-worker-update-session-token';
const RESOURCE_BODY = 'verified package bytes retained across a service worker update';
const RESOURCE_BYTES = Buffer.byteLength(RESOURCE_BODY);
const RESOURCE_SHA256 = createHash('sha256').update(RESOURCE_BODY).digest('hex');
const PREVIEW_PORT = process.env.PLAYWRIGHT_MODE === 'preview' ? 4173 : 5173;
const PREVIEW_ORIGIN = `http://127.0.0.1:${PREVIEW_PORT}`;

let proxyServer: Server | undefined;
let proxyOrigin = '';
let serveUpdatedWorker = false;
let updatedWorkerResponses = 0;

async function forwardRequest(request: IncomingMessage, response: ServerResponse) {
  const requestUrl = new URL(request.url ?? '/', proxyOrigin || 'http://127.0.0.1');

  if (requestUrl.pathname === '/__test/blank.html') {
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end('<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');
    return;
  }

  const upstream = await fetch(new URL(request.url ?? '/', PREVIEW_ORIGIN), { cache: 'no-store' });
  const contentType = upstream.headers.get('content-type') ?? 'application/octet-stream';

  if (requestUrl.pathname === '/sw.js') {
    const script = await upstream.text();
    const body = serveUpdatedWorker ? `${script}\n/* service-worker-update-fixture-v2 */` : script;
    if (serveUpdatedWorker) updatedWorkerResponses += 1;
    response.writeHead(upstream.status, {
      'content-type': contentType,
      'cache-control': 'no-store',
      'service-worker-allowed': '/',
    });
    response.end(body);
    return;
  }

  response.writeHead(upstream.status, {
    'content-type': contentType,
    'cache-control': upstream.headers.get('cache-control') ?? 'no-cache',
  });
  response.end(Buffer.from(await upstream.arrayBuffer()));
}

async function inspectOfflineState(page: Page, stageCacheName: string) {
  return page.evaluate(
    async ({ dbName, dbVersion, bookId, resourceUrl, progressId, annotationId, stageName }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(dbName, dbVersion);
        request.onerror = () =>
          reject(request.error ?? new Error('Could not open offline database'));
        request.onsuccess = () => resolve(request.result);
      });
      const transaction = db.transaction(
        ['downloadManifests', 'progress', 'annotations'],
        'readonly',
      );
      const read = <T>(request: IDBRequest<T>) =>
        new Promise<T>((resolve, reject) => {
          request.onerror = () => reject(request.error ?? new Error('IndexedDB read failed'));
          request.onsuccess = () => resolve(request.result);
        });
      const [manifest, progress, annotation] = await Promise.all([
        read(transaction.objectStore('downloadManifests').get(bookId)),
        read(transaction.objectStore('progress').get(progressId)),
        read(transaction.objectStore('annotations').get(annotationId)),
      ]);
      db.close();

      const cacheNames = await caches.keys();
      const hasPackageCache = Boolean(manifest && cacheNames.includes(manifest.cacheName));
      const packageResponse = hasPackageCache
        ? await (await caches.open(manifest.cacheName)).match(resourceUrl)
        : undefined;
      return {
        manifest: manifest ?? null,
        packageBody: packageResponse ? await packageResponse.text() : null,
        hasPackageCache,
        hasStageCache: cacheNames.includes(stageName),
        progress: progress ?? null,
        annotation: annotation ?? null,
      };
    },
    {
      dbName: DB_NAME,
      dbVersion: DB_VERSION,
      bookId: BOOK_ID,
      resourceUrl: `${proxyOrigin}/api/files/${BOOK_ID}/book.epub`,
      progressId: `${BOOK_ID}-progress`,
      annotationId: `${BOOK_ID}-annotation`,
      stageName: stageCacheName,
    },
  );
}

test.beforeAll(async () => {
  proxyServer = createServer((request, response) => {
    void forwardRequest(request, response).catch((error: unknown) => {
      if (!response.headersSent) response.writeHead(502, { 'content-type': 'text/plain' });
      response.end(error instanceof Error ? error.message : String(error));
    });
  });
  await new Promise<void>((resolve, reject) => {
    proxyServer?.once('error', reject);
    proxyServer?.listen(0, '127.0.0.1', resolve);
  });
  const address = proxyServer.address();
  if (!address || typeof address === 'string')
    throw new Error('Could not bind the update-test proxy');
  proxyOrigin = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  if (!proxyServer) return;
  await new Promise<void>((resolve, reject) => {
    proxyServer?.close((error) => (error ? reject(error) : resolve()));
  });
});

test('@pwa activates a changed worker without losing offline package or user data', async ({
  page,
}, testInfo) => {
  test.skip(
    process.env.PLAYWRIGHT_MODE !== 'preview' || testInfo.project.name !== 'pwa-chromium',
    'Requires the built PWA service worker in the pwa-chromium preview project',
  );

  const cacheName = bookCacheName(BOOK_ID, ATTEMPT_ID);
  const resourceUrl = `${proxyOrigin}/api/files/${BOOK_ID}/book.epub`;
  const initialStageCacheName = `${STAGING_CACHE_PREFIX}${BOOK_ID}/initial-stage`;
  const updateStageCacheName = `${STAGING_CACHE_PREFIX}${BOOK_ID}/update-stage`;
  const now = Date.now();
  const manifest = {
    bookId: BOOK_ID,
    packageVersion: 'file-update-test-v1',
    attemptId: ATTEMPT_ID,
    state: 'complete',
    resources: [{ url: resourceUrl, bytes: RESOURCE_BYTES, sha256: RESOURCE_SHA256 }],
    totalBytes: RESOURCE_BYTES,
    expectedBytes: RESOURCE_BYTES,
    cacheName,
    stagingCacheName: initialStageCacheName,
    lastAccess: now,
    createdAt: now,
    updatedAt: now,
  };
  const progressCiphertext = await encryptJSON(
    {
      cfi: 'epubcfi(/6/2[chapter1]!/4/2/1:0)',
      percentage: 25,
      lastRead: now,
      mutationId: `${BOOK_ID}-progress-mutation`,
    },
    SESSION_TOKEN,
  );
  const annotationCiphertext = await encryptJSON(
    {
      type: 'highlight',
      cfi: 'epubcfi(/6/2[chapter1]!/4/2/1:0)',
      endCfi: 'epubcfi(/6/2[chapter1]!/4/2/1:12)',
      text: 'UPDATE RETENTION ANNOTATION',
      color: '#ffff00',
      chapter: 'chapter1.xhtml',
      createdAt: now,
      mutationId: `${BOOK_ID}-annotation-mutation`,
    },
    SESSION_TOKEN,
  );

  await page.goto(`${proxyOrigin}/__test/blank.html`);
  await page.evaluate(
    async ({
      dbName,
      dbVersion,
      resourceUrl,
      body,
      manifestRow,
      initialStageName,
      progressRow,
      annotationRow,
    }) => {
      const request = indexedDB.open(dbName, dbVersion);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('downloadManifests')) {
          const manifests = db.createObjectStore('downloadManifests', { keyPath: 'bookId' });
          manifests.createIndex('state', 'state');
          manifests.createIndex('lastAccess', 'lastAccess');
        }
        for (const name of ['progress', 'annotations']) {
          if (!db.objectStoreNames.contains(name)) {
            const store = db.createObjectStore(name, { keyPath: 'id' });
            store.createIndex('bookId', 'bookId');
            store.createIndex('synced', 'synced');
          }
        }
      };
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        request.onerror = () =>
          reject(request.error ?? new Error('Could not create offline test database'));
        request.onsuccess = () => resolve(request.result);
      });
      const transaction = db.transaction(
        ['downloadManifests', 'progress', 'annotations'],
        'readwrite',
      );
      transaction.objectStore('downloadManifests').put(manifestRow);
      transaction.objectStore('progress').put(progressRow);
      transaction.objectStore('annotations').put(annotationRow);
      await new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onerror = () =>
          reject(transaction.error ?? new Error('Could not seed offline records'));
        transaction.onabort = () =>
          reject(transaction.error ?? new Error('Offline record seed was aborted'));
      });
      db.close();
      await (
        await caches.open(manifestRow.cacheName)
      ).put(
        resourceUrl,
        new Response(body, { headers: { 'content-type': 'application/epub+zip' } }),
      );
      await caches.open(initialStageName);
    },
    {
      dbName: DB_NAME,
      dbVersion: DB_VERSION,
      resourceUrl,
      body: RESOURCE_BODY,
      manifestRow: manifest,
      initialStageName: initialStageCacheName,
      progressRow: {
        id: `${BOOK_ID}-progress`,
        bookId: BOOK_ID,
        synced: false,
        encryptedPayload: progressCiphertext,
      },
      annotationRow: {
        id: `${BOOK_ID}-annotation`,
        bookId: BOOK_ID,
        synced: false,
        encryptedPayload: annotationCiphertext,
      },
    },
  );

  await page.goto(`${proxyOrigin}/`);
  await waitForServiceWorkerActivation(page);
  await page.reload();
  await expect
    .poll(async () => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
    .toBe(true);
  await expect
    .poll(async () => {
      const state = await inspectOfflineState(page, initialStageCacheName);
      return state.manifest?.stagingCacheName === null && !state.hasStageCache;
    })
    .toBe(true);

  await page.evaluate(
    async ({ dbName, dbVersion, bookId, stageName }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(dbName, dbVersion);
        request.onerror = () =>
          reject(request.error ?? new Error('Could not reopen offline database'));
        request.onsuccess = () => resolve(request.result);
      });
      const transaction = db.transaction('downloadManifests', 'readwrite');
      const request = transaction.objectStore('downloadManifests').get(bookId);
      request.onsuccess = () => {
        if (!request.result) {
          transaction.abort();
          return;
        }
        transaction.objectStore('downloadManifests').put({
          ...request.result,
          stagingCacheName: stageName,
          updatedAt: Date.now(),
        });
      };
      await new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onerror = () =>
          reject(transaction.error ?? new Error('Could not mark update recovery'));
        transaction.onabort = () =>
          reject(transaction.error ?? new Error('Update recovery seed was aborted'));
      });
      db.close();
      await caches.open(stageName);
    },
    { dbName: DB_NAME, dbVersion: DB_VERSION, bookId: BOOK_ID, stageName: updateStageCacheName },
  );

  // Playwright cannot route updated worker main-script requests. Serve the real
  // built worker through this loopback proxy, then change one comment so the
  // browser's byte-comparison update algorithm installs a genuine new worker.
  serveUpdatedWorker = true;
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    await registration.update();
  });
  await expect
    .poll(async () =>
      page.evaluate(async () =>
        Boolean((await navigator.serviceWorker.getRegistration())?.waiting),
      ),
    )
    .toBe(true);
  await expect(page.getByRole('button', { name: 'Update', exact: true })).toBeVisible();
  expect(updatedWorkerResponses).toBeGreaterThan(0);

  const pageReloaded = page.waitForEvent('load');
  await page.getByRole('button', { name: 'Update', exact: true }).click();
  await pageReloaded;
  await expect
    .poll(async () =>
      page.evaluate(async () => {
        const registration = await navigator.serviceWorker.ready;
        return Boolean(
          registration.active &&
          registration.waiting === null &&
          navigator.serviceWorker.controller === registration.active,
        );
      }),
    )
    .toBe(true);

  await expect
    .poll(async () => {
      const state = await inspectOfflineState(page, updateStageCacheName);
      return state.manifest?.stagingCacheName === null && !state.hasStageCache;
    })
    .toBe(true);
  const state = await inspectOfflineState(page, updateStageCacheName);
  expect(state.manifest).toMatchObject({
    bookId: BOOK_ID,
    state: 'complete',
    cacheName,
    stagingCacheName: null,
  });
  expect(state.packageBody).toBe(RESOURCE_BODY);
  expect(state.hasPackageCache).toBe(true);
  expect(state.progress?.encryptedPayload).toBe(progressCiphertext);
  expect(state.annotation?.encryptedPayload).toBe(annotationCiphertext);
});
