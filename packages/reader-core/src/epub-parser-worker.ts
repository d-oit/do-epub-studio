import { createTraceId } from '@do-epub-studio/shared';
import {
  archiveRejectionFromError,
  ArchiveRejectionError,
} from '@do-epub-studio/shared/src/ingest-limits';

export interface EpubParseResult {
  valid: boolean;
  error?: string;
  /** Stable archive-rejection code (see shared ingest-limits taxonomy). */
  code?: string;
  data?: ArrayBuffer;
}

interface WorkerPoolMessage {
  type: 'parse';
  id: string;
  source: string | Uint8Array;
}

interface WorkerResultMessage {
  type: 'result';
  id: string;
  result: EpubParseResult;
}

type MainToWorkerMessage = WorkerPoolMessage;
type WorkerToMainMessage = WorkerResultMessage | { type: 'ready' };

interface PendingWorkerParse {
  resolve: (result: EpubParseResult) => void;
  reject: (error: Error) => void;
  source: string | Uint8Array;
  sent: boolean;
  ownerId: string;
  timer: ReturnType<typeof setTimeout>;
}

const PARSE_TIMEOUT_MS = 30_000;
const WORKER_READY_TIMEOUT_MS = 5_000;

/**
 * A lease represents one owner's (loader's) usage of the shared parser worker.
 * Each lease tracks its own pending requests so releasing one owner never
 * affects another owner's in-flight parses. The underlying worker is
 * reference-counted: it is terminated only when the last lease is released.
 */
export interface ParserWorkerLease {
  readonly ownerId: string;
  parse(source: string | Uint8Array): Promise<EpubParseResult>;
  release(): void;
}

class EpubParserWorkerPool {
  private worker: Worker | null = null;
  private pending = new Map<string, PendingWorkerParse>();
  private leases = new Map<string, { pendingIds: Set<string> }>();
  private idCounter = 0;
  private leaseCounter = 0;
  private terminated = false;
  /** True once the worker posts its 'ready' handshake — proof the script loaded. */
  private workerReady = false;
  private workerReadyTimeout: ReturnType<typeof setTimeout> | null = null;

  private getWorker(): Worker | null {
    if (this.worker) return this.worker;
    if (this.terminated) return null;
    if (typeof Worker === 'undefined') return null;

    try {
      const workerUrl = new URL('./epub-parser.worker.ts', import.meta.url);
      const worker = new Worker(workerUrl, { type: 'module' });
      this.worker = worker;
      this.workerReady = false;

      worker.onmessage = (event: MessageEvent<WorkerToMainMessage>) => {
        if (this.worker !== worker) return;
        const data = event.data;
        if (data.type === 'ready') {
          this.workerReady = true;
          this.clearWorkerReadyTimeout();
          for (const [id, pending] of this.pending) {
            this.postPending(worker, id, pending);
          }
          return;
        }
        const pending = this.pending.get(data.id);
        if (pending) {
          clearTimeout(pending.timer);
          pending.resolve(data.result);
          this.pending.delete(data.id);
          const lease = this.leases.get(pending.ownerId);
          if (lease) lease.pendingIds.delete(data.id);
        }
      };

      worker.onerror = (event) => {
        const msg =
          event.message ??
          (event.filename
            ? `Worker load failed: ${event.filename}:${event.lineno}`
            : 'Worker initialization failed');
        this.handleWorkerFailure(worker, new Error(msg));
      };

      this.workerReadyTimeout = setTimeout(() => {
        this.handleWorkerFailure(worker, new Error('Worker initialization timed out'));
      }, WORKER_READY_TIMEOUT_MS);
    } catch {
      return null;
    }

    return this.worker;
  }

  private postPending(worker: Worker, id: string, pending: PendingWorkerParse): void {
    if (pending.sent || this.worker !== worker) return;
    const message: MainToWorkerMessage = {
      type: 'parse',
      id,
      source: pending.source,
    };
    try {
      if (pending.source instanceof Uint8Array) {
        worker.postMessage(message, [pending.source.buffer as ArrayBuffer]);
      } else {
        worker.postMessage(message);
      }
      pending.sent = true;
    } catch (error) {
      clearTimeout(pending.timer);
      this.pending.delete(id);
      const lease = this.leases.get(pending.ownerId);
      if (lease) lease.pendingIds.delete(id);
      pending.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private clearWorkerReadyTimeout(): void {
    if (this.workerReadyTimeout !== null) {
      clearTimeout(this.workerReadyTimeout);
      this.workerReadyTimeout = null;
    }
  }

  private handleWorkerFailure(worker: Worker, error: Error): void {
    if (this.worker !== worker) return;
    this.clearWorkerReadyTimeout();
    const pendingList = [...this.pending.values()];
    this.pending.clear();
    for (const lease of this.leases.values()) {
      lease.pendingIds.clear();
    }

    if (!this.workerReady) {
      // If the worker never became ready, use the documented main-thread
      // fallback instead of leaving pending parses until their outer timeout.
      for (const pending of pendingList) {
        clearTimeout(pending.timer);
        void this.fallbackParse(pending.source).then(pending.resolve, pending.reject);
      }
    } else {
      for (const pending of pendingList) {
        clearTimeout(pending.timer);
        pending.reject(error);
      }
    }

    try {
      worker.terminate();
    } catch {
      // already terminated by the runtime
    }
    this.worker = null;
  }

  acquireLease(): ParserWorkerLease {
    const ownerId = `lease_${++this.leaseCounter}`;
    let released = false;

    // Register lazily: creating a loader must stay cheap, and a lease that
    // never parses must not start a worker or grow the pool state.
    const ensureRegistered = (): void => {
      if (!this.leases.has(ownerId)) {
        this.leases.set(ownerId, { pendingIds: new Set() });
        // A previous last-lease release terminated the shared worker; a new
        // parse must be able to spawn a fresh one instead of using fallback.
        this.terminated = false;
      }
    };

    return {
      ownerId,
      parse: (source: string | Uint8Array): Promise<EpubParseResult> => {
        if (released) {
          return Promise.reject(new Error('Parser lease has been released'));
        }
        ensureRegistered();
        return this.parseForOwner(ownerId, source);
      },
      release: (): void => {
        if (released) return;
        released = true;
        if (this.leases.has(ownerId)) {
          this.releaseLease(ownerId);
        }
      },
    };
  }

  private parseForOwner(ownerId: string, source: string | Uint8Array): Promise<EpubParseResult> {
    const lease = this.leases.get(ownerId);
    if (!lease) {
      return Promise.reject(new Error('Unknown parser lease'));
    }

    const worker = this.getWorker();
    if (!worker) {
      return this.fallbackParse(source);
    }

    const id = `parse_${++this.idCounter}`;

    return new Promise<EpubParseResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        lease.pendingIds.delete(id);
        const error = new Error('EPUB parse timeout');
        Object.assign(error, { code: 'timeout' });
        reject(error);
      }, PARSE_TIMEOUT_MS);

      const pending: PendingWorkerParse = {
        resolve: (result) => {
          clearTimeout(timer);
          resolve(result);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
        source,
        sent: false,
        ownerId,
        timer,
      };
      this.pending.set(id, pending);
      lease.pendingIds.add(id);

      if (this.workerReady) {
        this.postPending(worker, id, pending);
      }
    });
  }

  private releaseLease(ownerId: string): void {
    const lease = this.leases.get(ownerId);
    if (!lease) return;
    this.leases.delete(ownerId);

    // Cancel only this owner's pending requests; other owners are unaffected.
    const error = new Error('Parser lease released');
    Object.assign(error, { code: 'lease-released' });
    for (const id of lease.pendingIds) {
      const pending = this.pending.get(id);
      if (pending) {
        clearTimeout(pending.timer);
        this.pending.delete(id);
        pending.reject(error);
      }
    }
    lease.pendingIds.clear();

    // Terminate the shared worker only when the last lease is gone.
    if (this.leases.size === 0) {
      this.terminateInternal();
    }
  }

  private async fallbackParse(source: string | Uint8Array): Promise<EpubParseResult> {
    try {
      let data: Uint8Array;
      if (typeof source === 'string') {
        const response = await fetch(source);
        if (!response.ok) {
          throw new Error(`Failed to fetch EPUB: ${response.statusText}`);
        }
        const buffer = await response.arrayBuffer();
        data = new Uint8Array(buffer);
      } else {
        data = source;
      }

      // A static import would pull fallback-only validation into the reader route.
      const { validateArchive } = await import('./archive-validator');
      await validateArchive(data, { timeoutMs: 10_000, traceId: createTraceId() });

      return { valid: true, data: data.buffer as ArrayBuffer };
    } catch (error) {
      if (
        error instanceof ArchiveRejectionError ||
        (error instanceof Error && error.name === 'TimeoutError')
      ) {
        const rejection = archiveRejectionFromError(error);
        return {
          valid: false,
          code: rejection.code,
          error: rejection.message,
        };
      }
      return {
        valid: false,
        code: 'invalid-archive',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private terminateInternal(): void {
    this.terminated = true;
    this.clearWorkerReadyTimeout();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    const error = new Error('Worker terminated');
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    for (const lease of this.leases.values()) {
      lease.pendingIds.clear();
    }
  }

  /** Force-terminate the pool regardless of lease count. Used in tests. */
  terminate(): void {
    this.leases.clear();
    this.terminateInternal();
  }
}

let globalPool: EpubParserWorkerPool | null = null;

function getPool(): EpubParserWorkerPool {
  if (!globalPool) {
    globalPool = new EpubParserWorkerPool();
  }
  return globalPool;
}

/**
 * Acquire a lease on the shared parser worker. Each loader/preview should
 * acquire exactly one lease for its lifetime and release it on destroy.
 * The underlying worker is reference-counted and terminated only when the
 * last lease is released.
 */
export function acquireParserLease(): ParserWorkerLease {
  return getPool().acquireLease();
}

/**
 * @deprecated Use `acquireParserLease()` for owner-scoped parsing.
 * Kept for backward compatibility; delegates to a short-lived internal lease.
 */
export async function parseEpubInWorker(source: string | Uint8Array): Promise<EpubParseResult> {
  const lease = getPool().acquireLease();
  try {
    return await lease.parse(source);
  } finally {
    lease.release();
  }
}

/**
 * @deprecated Use `lease.release()` on the lease returned by
 * `acquireParserLease()`. This force-terminates the shared pool and all
 * owners' pending requests.
 */
export function terminateParserWorker(): void {
  if (globalPool) {
    globalPool.terminate();
    globalPool = null;
  }
}
