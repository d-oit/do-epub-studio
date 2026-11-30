import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  getStorageEstimate,
  getPersistentStorageStatus,
  requestPersistentStorage,
} from './storage-policy';

describe('storage-policy', () => {
  const originalStorageDescriptor = Object.getOwnPropertyDescriptor(navigator, 'storage');

  function setNavigatorStorage(value: unknown) {
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      writable: true,
      value,
    });
  }

  afterEach(() => {
    if (originalStorageDescriptor) {
      Object.defineProperty(navigator, 'storage', originalStorageDescriptor);
    } else {
      Reflect.deleteProperty(navigator, 'storage');
    }
    vi.restoreAllMocks();
  });

  describe('getStorageEstimate', () => {
    it('returns usage and quota when navigator.storage.estimate is supported', async () => {
      setNavigatorStorage({
        estimate: vi.fn().mockResolvedValue({ usage: 1024, quota: 10240 }),
      });

      await expect(getStorageEstimate()).resolves.toEqual({ usage: 1024, quota: 10240 });
    });

    it('defaults missing usage and quota fields to zero', async () => {
      setNavigatorStorage({
        estimate: vi.fn().mockResolvedValue({}),
      });

      await expect(getStorageEstimate()).resolves.toEqual({ usage: 0, quota: 0 });
    });

    it('returns null when navigator.storage is missing or lacks estimate', async () => {
      setNavigatorStorage(undefined);
      await expect(getStorageEstimate()).resolves.toBeNull();

      setNavigatorStorage({});
      await expect(getStorageEstimate()).resolves.toBeNull();
    });

    it('returns null when estimate() rejects', async () => {
      setNavigatorStorage({
        estimate: vi.fn().mockRejectedValue(new Error('quota unavailable')),
      });

      await expect(getStorageEstimate()).resolves.toBeNull();
    });
  });

  describe('getPersistentStorageStatus', () => {
    it('returns supported=false when storage or persisted() is unavailable', async () => {
      setNavigatorStorage(undefined);
      await expect(getPersistentStorageStatus()).resolves.toEqual({
        supported: false,
        persisted: false,
        denied: false,
      });

      setNavigatorStorage({ estimate: vi.fn() });
      await expect(getPersistentStorageStatus()).resolves.toEqual({
        supported: false,
        persisted: false,
        denied: false,
      });
    });

    it('returns persisted true or false when supported', async () => {
      setNavigatorStorage({
        estimate: vi.fn(),
        persisted: vi.fn().mockResolvedValue(true),
      });
      await expect(getPersistentStorageStatus()).resolves.toEqual({
        supported: true,
        persisted: true,
        denied: false,
      });

      setNavigatorStorage({
        estimate: vi.fn(),
        persisted: vi.fn().mockResolvedValue(false),
      });
      await expect(getPersistentStorageStatus()).resolves.toEqual({
        supported: true,
        persisted: false,
        denied: false,
      });
    });

    it('returns supported=true, persisted=false when persisted() rejects', async () => {
      setNavigatorStorage({
        estimate: vi.fn(),
        persisted: vi.fn().mockRejectedValue(new Error('denied')),
      });

      await expect(getPersistentStorageStatus()).resolves.toEqual({
        supported: true,
        persisted: false,
        denied: false,
      });
    });
  });

  describe('requestPersistentStorage', () => {
    it('returns supported=false when storage or persist() is unavailable', async () => {
      setNavigatorStorage(undefined);
      await expect(requestPersistentStorage()).resolves.toEqual({
        supported: false,
        persisted: false,
        denied: false,
      });

      setNavigatorStorage({ estimate: vi.fn() });
      await expect(requestPersistentStorage()).resolves.toEqual({
        supported: false,
        persisted: false,
        denied: false,
      });
    });

    it('returns persisted=true, denied=false when granted', async () => {
      setNavigatorStorage({
        estimate: vi.fn(),
        persist: vi.fn().mockResolvedValue(true),
      });

      await expect(requestPersistentStorage()).resolves.toEqual({
        supported: true,
        persisted: true,
        denied: false,
      });
    });

    it('returns persisted=false, denied=true when browser denies persist()', async () => {
      setNavigatorStorage({
        estimate: vi.fn(),
        persist: vi.fn().mockResolvedValue(false),
      });

      await expect(requestPersistentStorage()).resolves.toEqual({
        supported: true,
        persisted: false,
        denied: true,
      });
    });

    it('returns persisted=false, denied=true when persist() rejects', async () => {
      setNavigatorStorage({
        estimate: vi.fn(),
        persist: vi.fn().mockRejectedValue(new Error('not allowed')),
      });

      await expect(requestPersistentStorage()).resolves.toEqual({
        supported: true,
        persisted: false,
        denied: true,
      });
    });
  });
});
