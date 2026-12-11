import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./prisma', () => ({
  prisma: {
    firmTemplate: { findUnique: vi.fn() },
    firmTemplateVersion: { findFirst: vi.fn(), create: vi.fn() },
  },
}))

import { prisma } from './prisma'
import { currentTemplateVersion, describeTemplateChange, restoreData, type TemplateState } from './firm-template-versions'

const db = prisma as any

const base: TemplateState = {
  name: 'Retainer',
  category: 'onboarding',
  description: null,
  body: 'Fee: {{fee_percentage}}',
  documentType: 'retainer',
  letterUse: null,
  letterDefault: false,
  isActive: true,
  signatureFields: null,
  fileName: null,
  filePath: null,
}

describe('describeTemplateChange', () => {
  it('names each kind of change', () => {
    expect(describeTemplateChange(null, base)).toBe('Created')
    expect(describeTemplateChange(base, { ...base, body: 'Fee: 40%', name: 'Retainer v2' })).toBe(
      'Edited the body; Renamed to “Retainer v2”',
    )
    expect(describeTemplateChange(base, { ...base, isActive: false })).toBe('Deactivated')
  })

  it('reports the file change rather than the fields it cleared', () => {
    const withFile = { ...base, fileName: 'a.pdf', filePath: '/u/a.pdf', signatureFields: '[{"id":"1"}]' }
    expect(describeTemplateChange(base, withFile)).toBe('Attached a.pdf')
    expect(describeTemplateChange(withFile, { ...withFile, fileName: 'b.pdf', filePath: '/u/b.pdf', signatureFields: null })).toBe(
      'Replaced the file with b.pdf',
    )
    expect(describeTemplateChange(withFile, { ...withFile, signatureFields: '[{"id":"1"},{"id":"2"}]' })).toBe(
      'Placed 2 signature fields',
    )
  })

  it('records nothing when nothing changed', () => {
    expect(describeTemplateChange(base, { ...base })).toBeNull()
  })
})

describe('restoreData', () => {
  const version = { ...base, signatureFields: '[{"id":"1"}]', filePath: '/u/a.pdf' }

  it('brings placed fields back only onto the file they were placed on', () => {
    expect(restoreData(version, { filePath: '/u/a.pdf' })).toHaveProperty('signatureFields', '[{"id":"1"}]')
    expect(restoreData(version, { filePath: '/u/b.pdf' })).not.toHaveProperty('signatureFields')
    expect(restoreData(version, { filePath: null })).not.toHaveProperty('signatureFields')
  })

  it('never touches the attached file', () => {
    const data = restoreData(version, { filePath: '/u/b.pdf' })
    expect(data).not.toHaveProperty('filePath')
    expect(data).not.toHaveProperty('fileName')
  })
})

describe('currentTemplateVersion', () => {
  beforeEach(() => vi.clearAllMocks())

  it('is the latest recorded version', async () => {
    db.firmTemplateVersion.findFirst.mockResolvedValue({ version: 4 })
    expect(await currentTemplateVersion('t1')).toBe(4)
    expect(db.firmTemplateVersion.create).not.toHaveBeenCalled()
  })

  it('records the current wording as version 1 for a template with no history', async () => {
    db.firmTemplateVersion.findFirst.mockResolvedValue(null)
    db.firmTemplate.findUnique.mockResolvedValue({ id: 't1', ...base })
    expect(await currentTemplateVersion('t1')).toBe(1)
    expect(db.firmTemplateVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ templateId: 't1', version: 1, body: base.body, summary: 'Wording when first sent' }),
    })
  })

  it('is null for an id that is not a firm template', async () => {
    db.firmTemplateVersion.findFirst.mockResolvedValue(null)
    db.firmTemplate.findUnique.mockResolvedValue(null)
    expect(await currentTemplateVersion('sign-tpl')).toBeNull()
  })
})
