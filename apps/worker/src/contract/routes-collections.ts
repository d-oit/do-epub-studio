import { z } from 'zod';
import {
  CollectionCreateSchema,
  CollectionUpdateSchema,
  CollectionItemAddSchema,
  CollectionResponseSchema,
  ApiActionSuccessEnvelopeSchema,
  apiSuccessEnvelope,
} from '@do-epub-studio/schema';

import type { ApiContractEntry } from './types';

/**
 * Reader-managed personal collections route contracts (#1692).
 *
 * Kept in a dedicated file so routes-reader.ts stays under the 500-line cap.
 */

const CollectionListResponseSchema = apiSuccessEnvelope(z.array(CollectionResponseSchema));

/** PATCH returns the collection without itemCount (it is not re-counted). */
const CollectionUpdateResponseSchema = apiSuccessEnvelope(
  CollectionResponseSchema.omit({ itemCount: true }),
);

const CollectionItemSchema = z.object({
  bookId: z.string(),
  title: z.string(),
  authorName: z.string().nullable(),
  coverImageUrl: z.string().nullable(),
  sortOrder: z.number(),
  addedAt: z.string(),
});

const CollectionItemsResponseSchema = apiSuccessEnvelope(z.array(CollectionItemSchema));

export const collectionsRoutes: ApiContractEntry[] = [
  {
    path: '/api/collections',
    method: 'GET',
    auth: 'reader',
    statusCodes: [200],
    response: CollectionListResponseSchema,
  },
  {
    path: '/api/collections',
    method: 'POST',
    auth: 'reader',
    statusCodes: [201],
    request: { body: CollectionCreateSchema },
    response: apiSuccessEnvelope(CollectionResponseSchema),
  },
  {
    path: '/api/collections/:id',
    method: 'PATCH',
    auth: 'reader',
    statusCodes: [200],
    request: { body: CollectionUpdateSchema },
    response: CollectionUpdateResponseSchema,
  },
  {
    path: '/api/collections/:id',
    method: 'DELETE',
    auth: 'reader',
    statusCodes: [200],
    response: ApiActionSuccessEnvelopeSchema,
  },
  {
    path: '/api/collections/:id/items',
    method: 'GET',
    auth: 'reader',
    statusCodes: [200],
    response: CollectionItemsResponseSchema,
  },
  {
    path: '/api/collections/:id/items',
    method: 'POST',
    auth: 'reader',
    statusCodes: [201],
    request: { body: CollectionItemAddSchema },
    response: ApiActionSuccessEnvelopeSchema,
  },
  {
    path: '/api/collections/:id/items/:bookId',
    method: 'DELETE',
    auth: 'reader',
    statusCodes: [200],
    response: ApiActionSuccessEnvelopeSchema,
  },
];
