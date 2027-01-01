import { describe, it, expect } from 'vitest';
import {
  CollectionCreateSchema,
  CollectionUpdateSchema,
  CollectionItemAddSchema,
  CollectionResponseSchema,
} from '../schemas';

describe('CollectionCreateSchema', () => {
  it('accepts a minimal valid payload', () => {
    const result = CollectionCreateSchema.parse({ name: 'Favorites' });
    expect(result.name).toBe('Favorites');
    expect(result.description).toBeUndefined();
  });

  it('trims whitespace from name and description', () => {
    const result = CollectionCreateSchema.parse({
      name: '  Favorites  ',
      description: '  pinned books  ',
    });
    expect(result.name).toBe('Favorites');
    expect(result.description).toBe('pinned books');
  });

  it('rejects an empty or whitespace-only name', () => {
    expect(() => CollectionCreateSchema.parse({ name: '' })).toThrow();
    expect(() => CollectionCreateSchema.parse({ name: '   ' })).toThrow();
  });

  it('rejects a name above 255 chars', () => {
    expect(() => CollectionCreateSchema.parse({ name: 'x'.repeat(256) })).toThrow();
  });

  it('rejects a description above 2000 chars', () => {
    expect(() =>
      CollectionCreateSchema.parse({ name: 'ok', description: 'x'.repeat(2001) }),
    ).toThrow();
  });
});

describe('CollectionUpdateSchema', () => {
  it('accepts a partial update', () => {
    const result = CollectionUpdateSchema.parse({ sortOrder: 3 });
    expect(result.sortOrder).toBe(3);
    expect(result.name).toBeUndefined();
  });

  it('rejects a negative or non-integer sortOrder', () => {
    expect(() => CollectionUpdateSchema.parse({ sortOrder: -1 })).toThrow();
    expect(() => CollectionUpdateSchema.parse({ sortOrder: 1.5 })).toThrow();
  });

  it('rejects an empty name when provided', () => {
    expect(() => CollectionUpdateSchema.parse({ name: '' })).toThrow();
  });
});

describe('CollectionItemAddSchema', () => {
  it('accepts a uuid bookId', () => {
    const result = CollectionItemAddSchema.parse({
      bookId: '123e4567-e89b-42d3-a456-426614174000',
    });
    expect(result.bookId).toBe('123e4567-e89b-42d3-a456-426614174000');
  });

  it('rejects a non-uuid bookId', () => {
    expect(() => CollectionItemAddSchema.parse({ bookId: 'not-a-uuid' })).toThrow();
    expect(() => CollectionItemAddSchema.parse({ bookId: '' })).toThrow();
  });

  it('rejects a negative sortOrder', () => {
    expect(() =>
      CollectionItemAddSchema.parse({
        bookId: '123e4567-e89b-42d3-a456-426614174000',
        sortOrder: -1,
      }),
    ).toThrow();
  });
});

describe('CollectionResponseSchema', () => {
  it('accepts a well-formed response row', () => {
    const result = CollectionResponseSchema.parse({
      id: 'c1',
      name: 'Favorites',
      description: null,
      sortOrder: 0,
      itemCount: 2,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(result.itemCount).toBe(2);
  });

  it('rejects a row missing itemCount', () => {
    expect(() =>
      CollectionResponseSchema.parse({
        id: 'c1',
        name: 'Favorites',
        description: null,
        sortOrder: 0,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }),
    ).toThrow();
  });
});
