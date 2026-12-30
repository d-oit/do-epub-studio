import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import type { Env } from '../lib/env';
import type { AuthContext } from '../auth/middleware';
import { queryFirst, queryAll, execute } from '../db/client';
import { readerAuth } from '../middleware/auth';
import { NotFoundError, ForbiddenError } from '../lib/http-errors';
import {
  CollectionCreateSchema,
  CollectionUpdateSchema,
  CollectionItemAddSchema,
} from '@do-epub-studio/schema';

export const collectionsRouter = new Hono<{
  Bindings: Env;
  Variables: { auth: AuthContext };
}>();

interface CollectionRow {
  [key: string]: string | number | null | undefined;
  id: string;
  user_email: string;
  name: string;
  description: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
  item_count?: number;
}

/** Own collection or 404 — never 403, so users cannot probe others' collections. */
async function ownCollectionOr404(
  env: Env,
  id: string,
  email: string,
): Promise<CollectionRow> {
  const row = await queryFirst<CollectionRow>(
    env,
    `SELECT * FROM reader_collections WHERE id = ? AND user_email = ?`,
    [id, email],
  );
  if (!row) throw new NotFoundError('Collection');
  return row;
}

/** List the caller's collections with item counts. */
collectionsRouter.get('/', readerAuth, async (c) => {
  const auth = c.get('auth');
  const rows = await queryAll<CollectionRow>(
    c.env,
    `SELECT c.*, COUNT(i.book_id) as item_count
     FROM reader_collections c
     LEFT JOIN reader_collection_items i ON c.id = i.collection_id
     WHERE c.user_email = ?
     GROUP BY c.id
     ORDER BY c.sort_order ASC, c.created_at ASC`,
    [auth.email],
  );

  return c.json({
    ok: true,
    data: rows.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      sortOrder: row.sort_order,
      itemCount: row.item_count ?? 0,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
  });
});

/** Create a new personal collection. */
collectionsRouter.post(
  '/',
  readerAuth,
  zValidator('json', CollectionCreateSchema),
  async (c) => {
    const auth = c.get('auth');
    const body = c.req.valid('json');
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    await execute(
      c.env,
      `INSERT INTO reader_collections (id, user_email, name, description, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, auth.email, body.name, body.description ?? null, now, now],
    );

    return c.json(
      {
        ok: true,
        data: {
          id,
          name: body.name,
          description: body.description ?? null,
          sortOrder: 0,
          itemCount: 0,
          createdAt: now,
          updatedAt: now,
        },
      },
      201,
    );
  },
);

/** Update a collection's name, description, or sort order. */
collectionsRouter.patch(
  '/:id',
  readerAuth,
  zValidator('json', CollectionUpdateSchema),
  async (c) => {
    const auth = c.get('auth');
    const id = c.req.param('id');
    const body = c.req.valid('json');

    await ownCollectionOr404(c.env, id, auth.email);

    const updates: string[] = [];
    const args: (string | number)[] = [];
    if (body.name !== undefined) {
      updates.push('name = ?');
      args.push(body.name);
    }
    if (body.description !== undefined) {
      updates.push('description = ?');
      args.push(body.description);
    }
    if (body.sortOrder !== undefined) {
      updates.push('sort_order = ?');
      args.push(body.sortOrder);
    }
    if (updates.length > 0) {
      updates.push('updated_at = ?');
      args.push(new Date().toISOString());
      args.push(id);
      await execute(
        c.env,
        `UPDATE reader_collections SET ${updates.join(', ')} WHERE id = ?`,
        args,
      );
    }

    const updated = await ownCollectionOr404(c.env, id, auth.email);
    return c.json({
      ok: true,
      data: {
        id: updated.id,
        name: updated.name,
        description: updated.description,
        sortOrder: updated.sort_order,
        createdAt: updated.created_at,
        updatedAt: updated.updated_at,
      },
    });
  },
);

/** Delete a collection and its memberships. */
collectionsRouter.delete('/:id', readerAuth, async (c) => {
  const auth = c.get('auth');
  const id = c.req.param('id');

  await ownCollectionOr404(c.env, id, auth.email);
  await execute(c.env, `DELETE FROM reader_collections WHERE id = ?`, [id]);

  return c.json({ ok: true });
});

/** List books in a collection. Authorization checked per book via grants. */
collectionsRouter.get('/:id/items', readerAuth, async (c) => {
  const auth = c.get('auth');
  const id = c.req.param('id');

  await ownCollectionOr404(c.env, id, auth.email);

  const rows = await queryAll<{
    book_id: string;
    title: string;
    author_name: string | null;
    cover_image_url: string | null;
    sort_order: number;
    added_at: string;
  }>(
    c.env,
    `SELECT i.book_id, i.sort_order, i.added_at, b.title, b.author_name, b.cover_image_url
     FROM reader_collection_items i
     JOIN books b ON i.book_id = b.id
     JOIN book_access_grants g ON b.id = g.book_id
     WHERE i.collection_id = ?
       AND g.email = ?
       AND g.revoked_at IS NULL
       AND (g.expires_at IS NULL OR g.expires_at > datetime('now'))
       AND b.archived_at IS NULL
     ORDER BY i.sort_order ASC, i.added_at ASC`,
    [id, auth.email],
  );

  return c.json({
    ok: true,
    data: rows.map((row) => ({
      bookId: row.book_id,
      title: row.title,
      authorName: row.author_name,
      coverImageUrl: row.cover_image_url,
      sortOrder: row.sort_order,
      addedAt: row.added_at,
    })),
  });
});

/** Add a book to a collection. Book authorization verified via grants. */
collectionsRouter.post(
  '/:id/items',
  readerAuth,
  zValidator('json', CollectionItemAddSchema),
  async (c) => {
    const auth = c.get('auth');
    const id = c.req.param('id');
    const body = c.req.valid('json');

    await ownCollectionOr404(c.env, id, auth.email);

    // Verify the caller has read access to the book being added.
    const grant = await queryFirst<{ book_id: string }>(
      c.env,
      `SELECT book_id FROM book_access_grants
       WHERE book_id = ? AND email = ? AND revoked_at IS NULL
       AND (expires_at IS NULL OR expires_at > datetime('now'))`,
      [body.bookId, auth.email],
    );
    if (!grant) throw new ForbiddenError('Access denied');

    await execute(
      c.env,
      `INSERT OR IGNORE INTO reader_collection_items (collection_id, book_id, sort_order)
       VALUES (?, ?, ?)`,
      [id, body.bookId, body.sortOrder ?? 0],
    );

    return c.json({ ok: true }, 201);
  },
);

/** Remove a book from a collection. */
collectionsRouter.delete('/:id/items/:bookId', readerAuth, async (c) => {
  const auth = c.get('auth');
  const id = c.req.param('id');
  const bookId = c.req.param('bookId');

  await ownCollectionOr404(c.env, id, auth.email);
  await execute(
    c.env,
    `DELETE FROM reader_collection_items WHERE collection_id = ? AND book_id = ?`,
    [id, bookId],
  );

  return c.json({ ok: true });
});
