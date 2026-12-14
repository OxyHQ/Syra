import { CRAWLER_POLICY } from '@syra/shared-types/crawler-policy';
import { Router } from 'express';

const router = Router();

// Public and unmetered: a crawler holds no token and asks before anything else.
router.get('/robots.txt', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=3600').type('text/plain').send(CRAWLER_POLICY);
});

export default router;
