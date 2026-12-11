import { describe, expect, it } from 'vitest'
import { describeTemplateChange, restoreData, type TemplateState } from './firm-template-versions'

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
