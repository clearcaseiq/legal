import { Router, type Router as ExpressRouter } from 'express'
import { authMiddleware, type AuthRequest } from '../lib/auth'
import { adminMiddleware, requireAdminCapability } from '../lib/admin-access'
import { logger } from '../lib/logger'
import { prisma } from '../lib/prisma'
import { summarizeVenues } from '../lib/venue-intelligence'

const router: ExpressRouter = Router()

router.get(
  '/venue-intelligence',
  authMiddleware,
  adminMiddleware,
  requireAdminCapability('oversight'),
  async (_req: AuthRequest, res) => {
    try {
      const rows = await prisma.caseOutcome.findMany({
        where: { verificationStatus: 'verified' },
        select: {
          grossAmount: true,
          resolvedAt: true,
          createdAt: true,
          assessment: { select: { venueState: true, venueCounty: true, createdAt: true } },
        },
        take: 5000,
      })
      res.json({
        success: true,
        data: {
          judgePatterns: null,
          note: 'Totals use verified outcomes only. Judge-level patterns are not estimated because outcomes do not store a judge.',
          venues: summarizeVenues(
            rows.map((row) => ({
              venueState: row.assessment?.venueState || null,
              venueCounty: row.assessment?.venueCounty || null,
              grossAmount: row.grossAmount,
              openedAt: row.assessment?.createdAt || row.createdAt,
              resolvedAt: row.resolvedAt,
            })),
          ),
        },
      })
    } catch (error) {
      logger.error('Failed to summarize venue intelligence', { error })
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

export default router
