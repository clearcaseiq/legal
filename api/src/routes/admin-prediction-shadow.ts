import { Router, type Router as ExpressRouter } from 'express'
import { authMiddleware, type AuthRequest } from '../lib/auth'
import { adminMiddleware, requireAdminCapability } from '../lib/admin-access'
import { logger } from '../lib/logger'
import { reviewShadowPromotion, summarizeShadowComparisons } from '../lib/prediction-shadow'

const router: ExpressRouter = Router()

router.get(
  '/prediction-shadow',
  authMiddleware,
  adminMiddleware,
  requireAdminCapability('oversight'),
  async (_req: AuthRequest, res) => {
    try {
      res.json({ success: true, data: await summarizeShadowComparisons() })
    } catch (error) {
      logger.error('Failed to summarize shadow comparisons', { error })
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

router.post(
  '/prediction-shadow/review',
  authMiddleware,
  adminMiddleware,
  requireAdminCapability('oversight'),
  async (req: AuthRequest, res) => {
    try {
      const data = await reviewShadowPromotion(req.user?.id || null)
      res.json({ success: true, data })
    } catch (error) {
      logger.error('Failed to review shadow promotion', { error })
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

export default router
