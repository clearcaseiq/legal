/**
 * Platform admin API composer. Domain routers live in admin-*.ts; this file
 * only mounts them under /v1/admin so clients and build-app stay unchanged.
 */
import { Router, type Router as ExpressRouter } from 'express'
import misc from './admin-misc'
import analytics from './admin-analytics'
import config from './admin-config'
import users from './admin-users'
import cases from './admin-cases'
import attorneys from './admin-attorneys'
import caseResults from './admin-case-results'
import blog from './admin-blog'
import pageLinks from './admin-page-links'
import docs from './admin-docs'
import payments from './admin-payments'
import invitations from './admin-invitations'
import attorneyActivity from './admin-attorney-activity'
import correctionLearning from './admin-correction-learning'
import predictionShadow from './admin-prediction-shadow'
import venueIntelligence from './admin-venue-intelligence'

const router: ExpressRouter = Router()

router.use(misc)
router.use(analytics)
router.use(config)
router.use(users)
router.use(cases)
router.use(attorneys)
router.use(caseResults)
router.use(blog)
router.use(pageLinks)
router.use(docs)
router.use(payments)
router.use(invitations)
router.use(attorneyActivity)
router.use(correctionLearning)
router.use(predictionShadow)
router.use(venueIntelligence)

export default router
