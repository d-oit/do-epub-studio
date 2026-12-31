import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PrefetchManager } from '../lib/prefetch-manager';

describe('PrefetchManager', () => {
  let manager: PrefetchManager;
  let createdLinks: HTMLLinkElement[];

  beforeEach(() => {
    vi.useFakeTimers();
    createdLinks = [];
    // Provide a resolver so prefetch is enabled (without one, prefetch is
    // safely disabled per #1710 — no web-origin URL guessing).
    manager = new PrefetchManager({
      resolveResource: (href: string) => `blob:mock-book/${href}`,
    });

    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      if (tag === 'link') {
        const link = {
          rel: '',
          href: '',
          as: '',
          fetchPriority: '',
          crossOrigin: '',
          remove: vi.fn(),
        } as unknown as HTMLLinkElement;
        createdLinks.push(link);
        return link;
      }
      return document.createElement.call(document, tag);
    });
    vi.spyOn(document.head, 'appendChild').mockImplementation(() => ({}) as Node);
  });

  afterEach(() => {
    manager.destroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('spine tracking', () => {
    it('should set spine items', () => {
      manager.setSpine([
        { href: 'chapter1.html' },
        { href: 'chapter2.html' },
        { href: 'chapter3.html' },
      ]);
      expect(manager.getState().spineLength).toBe(3);
    });

    it('should track current index after chapter change', () => {
      manager.setSpine([{ href: 'chapter1.html' }, { href: 'chapter2.html' }]);
      manager.onChapterChange('chapter2.html');
      expect(manager.getState().currentIndex).toBe(1);
    });

    it('should skip prefetch when no resolver is provided (#1710)', async () => {
      const noResolverManager = new PrefetchManager();
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: false, effectiveType: '4g' },
        writable: true,
        configurable: true,
      });
      noResolverManager.setSpine([{ href: 'chapter1.html' }, { href: 'chapter2.html' }]);
      noResolverManager.onChapterChange('chapter1.html');
      await vi.advanceTimersByTimeAsync(600);
      // Without a book-scoped resolver, prefetch is safely disabled rather
      // than guessing web-origin URLs the renderer will never request.
      expect(noResolverManager.getState().hasPrefetchLink).toBe(false);
      expect(createdLinks.length).toBe(0);
      noResolverManager.destroy();
    });

    it('should use the resolver URL for prefetch links', async () => {
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: false, effectiveType: '4g' },
        writable: true,
        configurable: true,
      });
      manager.setSpine([{ href: 'chapter1.html' }, { href: 'chapter2.html' }]);
      manager.onChapterChange('chapter1.html');
      await vi.advanceTimersByTimeAsync(600);
      expect(createdLinks.length).toBe(1);
      expect(createdLinks[0]?.href).toBe('blob:mock-book/chapter2.html');
    });

    it('should resolve only the next chapter lazily via an async resolver', async () => {
      const resolveResource = vi.fn((href: string) => Promise.resolve(`blob:mock-book/${href}`));
      const lazyManager = new PrefetchManager({ resolveResource });
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: false, effectiveType: '4g' },
        writable: true,
        configurable: true,
      });
      lazyManager.setSpine([
        { href: 'chapter1.html' },
        { href: 'chapter2.html' },
        { href: 'chapter3.html' },
      ]);
      lazyManager.onChapterChange('chapter1.html');
      await vi.advanceTimersByTimeAsync(600);
      // Only the next spine item is resolved when prefetch fires — never the
      // whole spine upfront (which would decompress every chapter at load).
      expect(resolveResource).toHaveBeenCalledTimes(1);
      expect(resolveResource).toHaveBeenCalledWith('chapter2.html');
      expect(createdLinks.length).toBe(1);
      expect(createdLinks[0]?.href).toBe('blob:mock-book/chapter2.html');
      lazyManager.destroy();
    });

    it('should not create a prefetch link when destroyed while the resolver is pending', async () => {
      let resolvePending!: (url: string) => void;
      const resolveResource = vi.fn(
        () =>
          new Promise<string>((resolve) => {
            resolvePending = resolve;
          }),
      );
      const pendingManager = new PrefetchManager({ resolveResource });
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: false, effectiveType: '4g' },
        writable: true,
        configurable: true,
      });
      pendingManager.setSpine([{ href: 'chapter1.html' }, { href: 'chapter2.html' }]);
      pendingManager.onChapterChange('chapter1.html');
      await vi.advanceTimersByTimeAsync(600);
      expect(resolveResource).toHaveBeenCalledWith('chapter2.html');

      // Teardown while the resource resolution is still in flight.
      pendingManager.destroy();
      resolvePending('blob:mock-book/chapter2.html');
      await vi.advanceTimersByTimeAsync(10);

      expect(createdLinks.length).toBe(0);
      expect(pendingManager.getState().hasPrefetchLink).toBe(false);
    });
  });

  describe('network constraints', () => {
    it('should skip prefetch on save-data mode', async () => {
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: true, effectiveType: '4g' },
        writable: true,
        configurable: true,
      });
      manager.setSpine([{ href: 'chapter1.html' }, { href: 'chapter2.html' }]);
      manager.onChapterChange('chapter1.html');
      await vi.advanceTimersByTimeAsync(600);
      expect(manager.getState().hasPrefetchLink).toBe(false);
      expect(createdLinks.length).toBe(0);
    });

    it('should skip prefetch on 2g network', async () => {
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: false, effectiveType: '2g' },
        writable: true,
        configurable: true,
      });
      manager.setSpine([{ href: 'chapter1.html' }, { href: 'chapter2.html' }]);
      manager.onChapterChange('chapter1.html');
      await vi.advanceTimersByTimeAsync(600);
      expect(manager.getState().hasPrefetchLink).toBe(false);
      expect(createdLinks.length).toBe(0);
    });

    it('should skip prefetch on slow-2g network', async () => {
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: false, effectiveType: 'slow-2g' },
        writable: true,
        configurable: true,
      });
      manager.setSpine([{ href: 'chapter1.html' }, { href: 'chapter2.html' }]);
      manager.onChapterChange('chapter1.html');
      await vi.advanceTimersByTimeAsync(600);
      expect(manager.getState().hasPrefetchLink).toBe(false);
      expect(createdLinks.length).toBe(0);
    });

    it('should allow prefetch on 4g network', async () => {
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: false, effectiveType: '4g' },
        writable: true,
        configurable: true,
      });
      manager.setSpine([{ href: 'chapter1.html' }, { href: 'chapter2.html' }]);
      manager.onChapterChange('chapter1.html');
      await vi.advanceTimersByTimeAsync(500);
      expect(manager.getState().hasPrefetchLink).toBe(true);
      expect(createdLinks.length).toBe(1);
    });
  });

  describe('storage constraints', () => {
    it('should skip prefetch when storage quota is low', async () => {
      Object.defineProperty(navigator, 'storage', {
        value: {
          estimate: vi.fn().mockResolvedValue({ usage: 910, quota: 1000 }),
        },
        writable: true,
        configurable: true,
      });
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: false, effectiveType: '4g' },
        writable: true,
        configurable: true,
      });
      manager.setSpine([{ href: 'chapter1.html' }, { href: 'chapter2.html' }]);
      manager.onChapterChange('chapter1.html');
      await vi.advanceTimersByTimeAsync(500);
      expect(manager.getState().hasPrefetchLink).toBe(false);
      expect(createdLinks.length).toBe(0);
    });

    it('should allow prefetch when storage quota is sufficient', async () => {
      Object.defineProperty(navigator, 'storage', {
        value: {
          estimate: vi.fn().mockResolvedValue({ usage: 500, quota: 1000 }),
        },
        writable: true,
        configurable: true,
      });
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: false, effectiveType: '4g' },
        writable: true,
        configurable: true,
      });
      manager.setSpine([{ href: 'chapter1.html' }, { href: 'chapter2.html' }]);
      manager.onChapterChange('chapter1.html');
      await vi.advanceTimersByTimeAsync(500);
      expect(manager.getState().hasPrefetchLink).toBe(true);
      expect(createdLinks.length).toBe(1);
    });

    it('should allow prefetch when storage estimate is unavailable', async () => {
      Object.defineProperty(navigator, 'storage', {
        value: undefined,
        writable: true,
        configurable: true,
      });
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: false, effectiveType: '4g' },
        writable: true,
        configurable: true,
      });
      manager.setSpine([{ href: 'chapter1.html' }, { href: 'chapter2.html' }]);
      manager.onChapterChange('chapter1.html');
      await vi.advanceTimersByTimeAsync(500);
      expect(manager.getState().hasPrefetchLink).toBe(true);
      expect(createdLinks.length).toBe(1);
    });
  });

  describe('idle delay', () => {
    it('should not prefetch immediately after chapter change', () => {
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: false, effectiveType: '4g' },
        writable: true,
        configurable: true,
      });
      manager.setSpine([{ href: 'chapter1.html' }, { href: 'chapter2.html' }]);
      manager.onChapterChange('chapter1.html');
      expect(manager.getState().hasPendingPrefetch).toBe(true);
      expect(manager.getState().hasPrefetchLink).toBe(false);
      expect(createdLinks.length).toBe(0);
    });

    it('should prefetch after 500ms idle delay', async () => {
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: false, effectiveType: '4g' },
        writable: true,
        configurable: true,
      });
      manager.setSpine([{ href: 'chapter1.html' }, { href: 'chapter2.html' }]);
      manager.onChapterChange('chapter1.html');
      await vi.advanceTimersByTimeAsync(500);
      expect(manager.getState().hasPrefetchLink).toBe(true);
      expect(createdLinks.length).toBe(1);
    });

    it('should cancel pending prefetch on new chapter change', async () => {
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: false, effectiveType: '4g' },
        writable: true,
        configurable: true,
      });
      manager.setSpine([
        { href: 'chapter1.html' },
        { href: 'chapter2.html' },
        { href: 'chapter3.html' },
      ]);
      manager.onChapterChange('chapter1.html');
      vi.advanceTimersByTime(200);
      manager.onChapterChange('chapter2.html');
      await vi.advanceTimersByTimeAsync(200);
      expect(manager.getState().hasPrefetchLink).toBe(false);
      expect(createdLinks.length).toBe(0);
    });
  });

  describe('prefetch link properties', () => {
    it('should create link with fetchPriority low', async () => {
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: false, effectiveType: '4g' },
        writable: true,
        configurable: true,
      });
      manager.setSpine([{ href: 'chapter1.html' }, { href: 'chapter2.html' }]);
      manager.onChapterChange('chapter1.html');
      await vi.advanceTimersByTimeAsync(500);
      expect(createdLinks.length).toBe(1);
      expect(createdLinks[0]?.fetchPriority).toBe('low');
    });

    it('should create link with rel=prefetch', async () => {
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: false, effectiveType: '4g' },
        writable: true,
        configurable: true,
      });
      manager.setSpine([{ href: 'chapter1.html' }, { href: 'chapter2.html' }]);
      manager.onChapterChange('chapter1.html');
      await vi.advanceTimersByTimeAsync(500);
      expect(createdLinks.length).toBe(1);
      expect(createdLinks[0]?.rel).toBe('prefetch');
    });

    it('should create link with as=fetch', async () => {
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: false, effectiveType: '4g' },
        writable: true,
        configurable: true,
      });
      manager.setSpine([{ href: 'chapter1.html' }, { href: 'chapter2.html' }]);
      manager.onChapterChange('chapter1.html');
      await vi.advanceTimersByTimeAsync(500);
      expect(createdLinks.length).toBe(1);
      expect(createdLinks[0]?.as).toBe('fetch');
    });
  });

  describe('edge cases', () => {
    it('should not prefetch at end of spine', async () => {
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: false, effectiveType: '4g' },
        writable: true,
        configurable: true,
      });
      manager.setSpine([{ href: 'chapter1.html' }, { href: 'chapter2.html' }]);
      manager.onChapterChange('chapter2.html');
      await vi.advanceTimersByTimeAsync(500);
      expect(manager.getState().hasPrefetchLink).toBe(false);
      expect(createdLinks.length).toBe(0);
    });

    it('should not prefetch for unknown href', () => {
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: false, effectiveType: '4g' },
        writable: true,
        configurable: true,
      });
      manager.setSpine([{ href: 'chapter1.html' }, { href: 'chapter2.html' }]);
      manager.onChapterChange('unknown.html');
      expect(manager.getState().currentIndex).toBe(-1);
      expect(createdLinks.length).toBe(0);
    });

    it('should clean up on destroy', () => {
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: false, effectiveType: '4g' },
        writable: true,
        configurable: true,
      });
      manager.setSpine([{ href: 'chapter1.html' }, { href: 'chapter2.html' }]);
      manager.onChapterChange('chapter1.html');
      manager.destroy();
      expect(manager.getState().spineLength).toBe(0);
      expect(manager.getState().currentIndex).toBe(-1);
      expect(manager.getState().hasPendingPrefetch).toBe(false);
    });
  });

  describe('custom configuration', () => {
    it('should respect custom idle delay', async () => {
      const customManager = new PrefetchManager({
        idleDelayMs: 1000,
        resolveResource: (href: string) => `blob:mock-book/${href}`,
      });
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: false, effectiveType: '4g' },
        writable: true,
        configurable: true,
      });
      customManager.setSpine([{ href: 'chapter1.html' }, { href: 'chapter2.html' }]);
      customManager.onChapterChange('chapter1.html');
      await vi.advanceTimersByTimeAsync(500);
      expect(customManager.getState().hasPrefetchLink).toBe(false);
      expect(createdLinks.length).toBe(0);
      await vi.advanceTimersByTimeAsync(500);
      expect(customManager.getState().hasPrefetchLink).toBe(true);
      expect(createdLinks.length).toBe(1);
      customManager.destroy();
    });

    it('should respect custom skip network types', async () => {
      const customManager = new PrefetchManager({
        skipNetworkTypes: ['slow-2g', '2g', '3g'],
        resolveResource: (href: string) => `blob:mock-book/${href}`,
      });
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: false, effectiveType: '3g' },
        writable: true,
        configurable: true,
      });
      customManager.setSpine([{ href: 'chapter1.html' }, { href: 'chapter2.html' }]);
      customManager.onChapterChange('chapter1.html');
      await vi.advanceTimersByTimeAsync(500);
      expect(customManager.getState().hasPrefetchLink).toBe(false);
      expect(createdLinks.length).toBe(0);
      customManager.destroy();
    });

    it('should respect custom min storage free percent', async () => {
      const customManager = new PrefetchManager({
        minStorageFreePercent: 30,
        resolveResource: (href: string) => `blob:mock-book/${href}`,
      });
      Object.defineProperty(navigator, 'storage', {
        value: {
          estimate: vi.fn().mockResolvedValue({ usage: 800, quota: 1000 }),
        },
        writable: true,
        configurable: true,
      });
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: false, effectiveType: '4g' },
        writable: true,
        configurable: true,
      });
      customManager.setSpine([{ href: 'chapter1.html' }, { href: 'chapter2.html' }]);
      customManager.onChapterChange('chapter1.html');
      await vi.advanceTimersByTimeAsync(500);
      expect(customManager.getState().hasPrefetchLink).toBe(false);
      expect(createdLinks.length).toBe(0);
      customManager.destroy();
    });
  });
});
