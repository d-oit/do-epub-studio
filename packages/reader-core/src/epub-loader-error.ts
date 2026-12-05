/**
 * Error thrown by the reader loader when an import is rejected by the ingest
 * budget policy. `code` is the stable archive-rejection code from the shared
 * taxonomy (e.g. `unsafe-path`, `ratio`, `expanded-size`, `timeout`).
 */
export class EpubLoadError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'EpubLoadError';
  }
}
