import { describe, it, expect } from 'vitest';
import { chunkInsightBatches } from '../insight-sync';

describe('chunkInsightBatches', () => {
  it('splits entries into bounded batches', () => {
    const entries = Array.from({ length: 365 }, (_, i) => ({ date: String(i) }));
    const batches = chunkInsightBatches(entries, 100);
    expect(batches).toHaveLength(4);
    expect(batches[0]).toHaveLength(100);
    expect(batches[3]).toHaveLength(65);
  });

  it('sends one batch at the exact limit and two above it', () => {
    expect(chunkInsightBatches([1, 2, 3], 3)).toHaveLength(1);
    expect(chunkInsightBatches([1, 2, 3, 4], 3)).toHaveLength(2);
  });

  it('keeps empty input empty', () => {
    expect(chunkInsightBatches([], 100)).toEqual([]);
  });

  it('rejects a non-positive batch size instead of looping forever', () => {
    expect(() => chunkInsightBatches([{ date: '1' }], 0)).toThrow('batchSize');
    expect(() => chunkInsightBatches([{ date: '1' }], -1)).toThrow('batchSize');
    expect(() => chunkInsightBatches([{ date: '1' }], 1.5)).toThrow('batchSize');
  });
});
