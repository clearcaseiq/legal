import { describe, expect, it, vi } from 'vitest'

vi.mock('./prisma', () => ({ prisma: {} }))

import {
  acceptedCategoriesForRequestKey,
  computeRequestStatus,
  countRequestUploads,
  countUploadsForRequest,
  evidenceCategoriesForListing,
  evidenceCategoryForRequestKey,
  requestUploadSubcategory,
  isRequestedDocFulfilled,
  normalizeRequestedDocKeys,
  requestedDocLabel,
} from './document-request-status'

describe('request uploads land in a Supporting Documents row', () => {
  it('files wage and insurance requests under the Financial Impact categories', () => {
    expect(evidenceCategoryForRequestKey('wage_loss')).toBe('wage_verification')
    expect(evidenceCategoryForRequestKey('Wage loss documentation')).toBe('wage_verification')
    expect(evidenceCategoryForRequestKey('insurance')).toBe('insurance_letters')
    expect(evidenceCategoryForRequestKey('prior_treatment')).toBe('medical_records')
    expect(evidenceCategoryForRequestKey('product_preservation')).toBe('photos')
  })

  it('still fulfils the request from uploads filed under the old category', () => {
    const requestedAt = new Date('2026-09-01T00:00:00Z')
    const after = new Date('2026-09-02T00:00:00Z')
    const legacy = [
      { category: 'wage_loss', createdAt: after },
      { category: 'insurance', createdAt: after },
    ]
    expect(computeRequestStatus(['wage_loss', 'insurance'], legacy, requestedAt)).toBe('completed')
  })

  it('lists legacy spellings with the row category', () => {
    expect(evidenceCategoriesForListing('wage_verification')).toEqual(['wage_verification', 'wage_loss', 'lost_wages', 'wages'])
    expect(evidenceCategoriesForListing('insurance_letters')).toEqual([
      'insurance_letters',
      'insurance',
      'insurance_card',
      'insurance_info',
    ])
    expect(evidenceCategoriesForListing('photos')).toEqual(['photos'])
  })
})

describe('custom request items', () => {
  it('keeps the attorney wording, collapsing whitespace', () => {
    expect(normalizeRequestedDocKeys(['custom:  Rideshare   trip receipt '])).toEqual(['custom:Rideshare trip receipt'])
  })

  it('drops an empty custom item and dedupes repeats', () => {
    expect(normalizeRequestedDocKeys(['custom:   ', 'custom:Gym log', 'custom:Gym log', 'bills'])).toEqual([
      'custom:Gym log',
      'bills',
    ])
  })

  it('caps the text length', () => {
    const [key] = normalizeRequestedDocKeys([`custom:${'x'.repeat(300)}`])
    expect(key).toHaveLength('custom:'.length + 120)
  })

  it('labels a custom item with its own text', () => {
    expect(requestedDocLabel('custom:Rideshare trip receipt')).toBe('Rideshare trip receipt')
    expect(requestedDocLabel('dec_page')).toBe('Insurance declarations (Dec) page')
    expect(requestedDocLabel('some_unknown_key')).toBe('some unknown key')
  })

  it('prints an identifier-shaped custom item as words, and typed text as typed', () => {
    expect(requestedDocLabel('custom:client_pain_journal')).toBe('Client pain journal')
    expect(requestedDocLabel('custom:x-ray-disc')).toBe('X ray disc')
    expect(requestedDocLabel('custom:ER_discharge note')).toBe('ER_discharge note')
    expect(requestedDocLabel('custom:W-2 for 2025')).toBe('W-2 for 2025')
  })

  it('files and fulfils a custom item under the other category', () => {
    expect(evidenceCategoryForRequestKey('custom:Gym log')).toBe('other')
    expect(acceptedCategoriesForRequestKey('custom:Gym log')).toEqual(['other'])

    const requestedAt = new Date('2026-09-01T00:00:00Z')
    const after = new Date('2026-09-02T00:00:00Z')
    expect(computeRequestStatus(['custom:Gym log'], [], requestedAt)).toBe('pending')
    expect(computeRequestStatus(['custom:Gym log'], [{ category: 'other', createdAt: after }], requestedAt)).toBe(
      'completed',
    )
  })

  it('matches each of several custom items only to uploads tagged for it', () => {
    const requestedAt = new Date('2026-09-01T00:00:00Z')
    const after = new Date('2026-09-02T00:00:00Z')
    const keys = ['custom:Gym log', 'custom:Rideshare receipt']

    // An untagged `other` file cannot tell which item it answers.
    expect(computeRequestStatus(keys, [{ category: 'other', createdAt: after }], requestedAt)).toBe('pending')

    const oneTagged = [{ category: 'other', subcategory: 'custom:Gym log', createdAt: after }]
    expect(computeRequestStatus(keys, oneTagged, requestedAt)).toBe('partial')
    expect(isRequestedDocFulfilled({ key: 'custom:Rideshare receipt', evidenceFiles: oneTagged, requestCreatedAt: requestedAt, requestKeys: keys })).toBe(false)

    const bothTagged = [...oneTagged, { category: 'other', subcategory: 'custom:rideshare receipt', createdAt: after }]
    expect(computeRequestStatus(keys, bothTagged, requestedAt)).toBe('completed')
  })
})

describe('witness statement requests', () => {
  const requestedAt = new Date('2026-09-01T00:00:00Z')
  const after = new Date('2026-09-02T00:00:00Z')
  const witnessUpload = { category: 'witness_statements', subcategory: 'statements', createdAt: after }

  it('normalizes the label, singular or plural, to the preset key', () => {
    expect(normalizeRequestedDocKeys(['Witness statement', 'witness_statement'])).toEqual(['witness_statements'])
    expect(evidenceCategoryForRequestKey('witness_statements')).toBe('witness_statements')
  })

  it('is fulfilled by an upload into the Witness Statements slot', () => {
    expect(computeRequestStatus(['witness_statements'], [witnessUpload], requestedAt)).toBe('completed')
  })

  it('lets a custom item worded as a preset accept that preset slot', () => {
    expect(computeRequestStatus(['custom:Witness statement'], [witnessUpload], requestedAt)).toBe('completed')
    const taggedElsewhere = { ...witnessUpload, subcategory: 'custom:Gym log' }
    expect(computeRequestStatus(['custom:Witness statement'], [taggedElsewhere], requestedAt)).toBe('pending')
  })

  it('counts the uploads answering a request', () => {
    const files = [witnessUpload, { ...witnessUpload }, { category: 'bills', createdAt: after }]
    expect(countUploadsForRequest(['witness_statements'], files, requestedAt)).toBe(2)
    expect(countUploadsForRequest(['witness_statements', 'bills'], files, requestedAt)).toBe(3)
  })
})

describe('free-text request items', () => {
  const requestedAt = new Date('2026-09-01T00:00:00Z')
  const after = new Date('2026-09-02T00:00:00Z')

  it('files under other, tagged with the item text', () => {
    expect(evidenceCategoryForRequestKey('Rental car receipt')).toBe('other')
    expect(requestUploadSubcategory('Rental car receipt')).toBe('custom:Rental car receipt')
    expect(requestUploadSubcategory('custom:Gym log')).toBe('custom:Gym log')
    expect(requestUploadSubcategory('bills')).toBeNull()
  })

  it('is fulfilled by an other upload tagged for it', () => {
    const tagged = [{ category: 'other', subcategory: 'custom:Rental car receipt', createdAt: after }]
    expect(computeRequestStatus(['Rental car receipt'], tagged, requestedAt)).toBe('completed')
    expect(countRequestUploads({ key: 'Rental car receipt', evidenceFiles: tagged, requestCreatedAt: requestedAt })).toBe(1)
  })
})
