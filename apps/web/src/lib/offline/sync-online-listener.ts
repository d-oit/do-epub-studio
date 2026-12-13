import { cancelPendingRetry, ensureDrain } from './sync-engine';

/**
 * Connectivity wake-ups: the `online`/`offline` events and the service
 * worker's SYNC_REQUESTED message both start a drain. Teardown cancels the
 * pending retry timer so an unmounted listener cannot fire a stray drain.
 */
export function setupOnlineListener(): () => void {
  const handler = () => {
    if (navigator.onLine) {
      void ensureDrain();
    }
  };

  const swMessageHandler = (event: MessageEvent<{ type?: unknown }>) => {
    const data: unknown = event.data;
    if (
      typeof data === 'object' &&
      data !== null &&
      'type' in data &&
      data.type === 'SYNC_REQUESTED'
    ) {
      if (navigator.onLine) {
        void ensureDrain();
      }
    }
  };

  window.addEventListener('online', handler);
  window.addEventListener('offline', handler);

  const sw =
    typeof navigator !== 'undefined' && 'serviceWorker' in navigator
      ? navigator.serviceWorker
      : null;
  if (sw && typeof sw.addEventListener === 'function') {
    sw.addEventListener('message', swMessageHandler);
  }

  return () => {
    window.removeEventListener('online', handler);
    window.removeEventListener('offline', handler);
    if (sw && typeof sw.removeEventListener === 'function') {
      sw.removeEventListener('message', swMessageHandler);
    }
    cancelPendingRetry();
  };
}
