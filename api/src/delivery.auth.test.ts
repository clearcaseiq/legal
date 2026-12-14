import express from 'express'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import delivery, { deliveryDto } from './routes/delivery'

describe('delivery API authorization', () => {
  it('rejects unauthenticated provider and status reads', async () => {
    const app = express()
    app.use(express.json())
    app.use('/v1/attorney-dashboard', delivery)

    await request(app)
      .get('/v1/attorney-dashboard/leads/lead-1/delivery/providers')
      .expect(401)
    const status = await request(app)
      .get('/v1/attorney-dashboard/leads/lead-1/deliveries')
      .expect(401)
    expect(status.body.error).toBeTruthy()
  })

  it('redacts delivery secrets and provider responses', () => {
    const dto = deliveryDto({
      id: 'job-1',
      status: 'failed',
      destination: { fax: '+15551234567' },
      payload: { documentUrl: 'secret' },
      createdByEmail: 'private@example.com',
      attempts: [{ id: 'attempt-1', response: { raw: 'provider secret' }, status: 'failed' }],
    })
    expect(dto).toMatchObject({ id: 'job-1', attempts: [{ id: 'attempt-1', status: 'failed' }] })
    expect(JSON.stringify(dto)).not.toContain('secret')
    expect(JSON.stringify(dto)).not.toContain('+1555')
    expect(JSON.stringify(dto)).not.toContain('private@example.com')
  })
})
