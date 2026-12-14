import { describe, expect, it } from 'vitest'
import request from 'supertest'
import { buildApp } from './build-app'

describe('trust accounting route authorization', () => {
  const app = buildApp()

  it.each([
    ['get', '/v1/cases/case-1/trust-ledger'],
    ['post', '/v1/cases/case-1/trust-ledger'],
    ['post', '/v1/cases/case-1/settlement-statements/generate'],
    ['post', '/v1/cases/case-1/trust-reconciliations'],
    ['get', '/v1/case-tracker/case/case-1/settlement-statements'],
  ] as const)('requires authentication for %s %s', async (method, path) => {
    const response = await request(app)[method](path).send({})
    expect(response.status).toBe(401)
  })
})
