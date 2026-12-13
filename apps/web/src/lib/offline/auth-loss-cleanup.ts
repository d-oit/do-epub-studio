import { clearAllEncryptedData } from './db';
import { useAuthStore } from '../../stores/auth';

/**
 * Invoked on auth loss (manual or expired 401). Isolated in a standalone
 * module so `lib/api/core.ts` dynamic import never references `lib/offline/db.ts`
 * or `idb` statically or at build time from the app shell.
 *
 * `expectedSessionToken` is the session the caller authenticated with. When a
 * newer session has already taken over the device (the teardown runs after an
 * await, so a fast re-login can win the race), the wipe is skipped: wiping
 * here would destroy the newer session's live data. The superseded rows are
 * dropped on read instead (decryptEntry rejects foreign ciphertext).
 *
 * Besides user data, downloaded book packages (serving/staging caches +
 * manifests) are removed so a signed-out device does not retain a granted
 * book's content (issue #1485). The manifest/cache layer is imported lazily
 * inside the run so this module stays small at load time.
 */
export async function clearEncryptedDataOnAuthLoss(expectedSessionToken?: string): Promise<void> {
  if (expectedSessionToken) {
    const current = useAuthStore.getState().sessionToken;
    if (current && current !== expectedSessionToken) return;
  }
  await clearAllEncryptedData();

  const [{ listManifests, removeManifest }, { getCacheStorage }] = await Promise.all([
    import('./manifest-store'),
    import('./cache'),
  ]);
  const cacheStorage = getCacheStorage();
  const manifests = await listManifests();
  for (const manifest of manifests) {
    if (cacheStorage) {
      try {
        await cacheStorage.delete(manifest.cacheName);
      } catch {
        // In use; recovery will remove leftovers on next start.
      }
      if (manifest.stagingCacheName) {
        try {
          await cacheStorage.delete(manifest.stagingCacheName);
        } catch {
          // Best-effort.
        }
      }
    }
    await removeManifest(manifest.bookId);
  }
}
