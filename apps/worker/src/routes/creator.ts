import { Hono } from 'hono';
import type { Env } from '../lib/env';
import type { AuthContext } from '../auth/middleware';
import { queryAll } from '../db/client';
import { readerAuth } from '../middleware/auth';
import type { JsonRow } from '../lib/env';
import { feedbackRouter } from './creator-feedback';
import { referencesRouter } from './creator-references';
import { styleRouter } from './creator-style';
import { assistanceRouter } from './creator-assistance';

export const creatorRouter = new Hono<{ Bindings: Env; Variables: { auth: AuthContext } }>();

interface CreatorBookRow extends JsonRow {
  id: string;
  slug: string;
  title: string;
}

creatorRouter.get('/creator/books', readerAuth, async (c) => {
  const auth = c.get('auth');

  const books = await queryAll<CreatorBookRow>(
    c.env,
    `SELECT b.id AS id, b.slug AS slug, b.title AS title
     FROM books b
     JOIN book_creators bc ON bc.book_id = b.id
     JOIN users u ON u.id = bc.user_id
     WHERE u.email = ?
     ORDER BY b.title ASC LIMIT 200`,
    [auth.email],
  );

  return c.json({ ok: true, data: books });
});

// Domain route modules (feedback, references, style, assistance) mount here;
// each keeps its own handlers and DTOs, sharing the gates above.
creatorRouter.route('/', feedbackRouter);
creatorRouter.route('/', referencesRouter);
creatorRouter.route('/', styleRouter);
creatorRouter.route('/', assistanceRouter);
