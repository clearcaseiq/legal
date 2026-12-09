import { expect, test, type APIRequestContext } from '@playwright/test'

/**
 * Optional live-API smoke for ClearCaseIQ Sign readiness endpoints.
 *
 * Requires an admin bearer token:
 *   E2E_ADMIN_TOKEN=... pnpm test:e2e e2e/clearcaseiq-sign.smoke.e2e.spec.ts
 *
 * Defaults to http://localhost:4000. Skips cleanly when no token is set so CI
 * without sign credentials stays green.
 */

const apiUrl = (process.env.E2E_API_URL || 'http://localhost:4000').replace(/\/$/, '')
const adminToken = process.env.E2E_ADMIN_TOKEN || ''

test.describe('ClearCaseIQ Sign readiness smoke', () => {
  test.skip(!adminToken, 'Set E2E_ADMIN_TOKEN to run ClearCaseIQ Sign live readiness smoke')
  test.setTimeout(60_000)

  let api: APIRequestContext

  test.beforeAll(async ({ playwright }) => {
    api = await playwright.request.newContext({
      baseURL: apiUrl,
      extraHTTPHeaders: { Authorization: `Bearer ${adminToken}` },
    })
  })

  test.afterAll(async () => {
    await api?.dispose()
  })

  test('pilot + production readiness report A20 approved', async () => {
    const pilotRes = await api.get('/v1/admin/sign/pilot-readiness')
    expect(pilotRes.ok(), await pilotRes.text()).toBe(true)
    const pilot = await pilotRes.json()
    expect(pilot.productionBlocked).toBe(false)
    expect(Array.isArray(pilot.checks)).toBe(true)
    expect(pilot.consent?.version).toMatch(/cciq-esign-consent/)

    const prodRes = await api.get('/v1/admin/sign/production-readiness')
    expect(prodRes.ok(), await prodRes.text()).toBe(true)
    const prod = await prodRes.json()
    expect(prod.productionApproved).toBe(true)
    expect(prod.rollback?.length).toBeGreaterThan(0)
  })

  test('HIPAA readiness reports B5 still pending', async () => {
    const res = await api.get('/v1/admin/sign/hipaa-readiness')
    expect(res.ok(), await res.text()).toBe(true)
    const report = await res.json()
    expect(report.engineeringReady).toBe(true)
    expect(report.legalCleared).toBe(false)
    expect(report.b5Status).toBe('pending_approval')
    expect(Array.isArray(report.counselChecklist)).toBe(true)
    expect(report.counselChecklist.length).toBeGreaterThan(0)
  })
})
