import { Hono } from 'hono';
import type { Env } from '../../lib/env';
import type { AuthContext } from '../../auth/middleware';
import { progressRouter } from './progress';
import { bookmarksRouter } from './bookmarks';
import { highlightsRouter } from './highlights';
import { insightsRouter } from './insights';
import { interchangeRouter } from './interchange';
import { glossaryRouter } from './glossary';

export const readerStateRouter = new Hono<{ Bindings: Env; Variables: { auth: AuthContext } }>();

readerStateRouter.route('/', progressRouter);
readerStateRouter.route('/', bookmarksRouter);
readerStateRouter.route('/', highlightsRouter);
readerStateRouter.route('/', insightsRouter);
readerStateRouter.route('/', interchangeRouter);
readerStateRouter.route('/', glossaryRouter);
