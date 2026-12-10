/**
 * Firm PDF templates must have Place-fields layouts before send.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PDFDocument } from 'pdf-lib'

vi.mock('../prisma', () => ({
  prisma: {
    firmTemplate: { findFirst: vi.fn() },
    leadSubmission: { findUnique: vi.fn() },
  },
}))
vi.mock('../object-storage', () => ({
  ensureLocalCopy: vi.fn(async (p: string) => fs.existsSync(p)),
  persistUpload: vi.fn(async () => undefined),
}))
vi.mock('./esign-service', () => ({
  createEnvelopeForLead: vi.fn(),
}))
vi.mock('../intake-acquire', () => ({
  completeWelcomePacketForLead: vi.fn(),
  isRetainerTemplateName: vi.fn(() => false),
  isWelcomeTemplateName: vi.fn(() => false),
  markSendRetainerTaskDone: vi.fn(),
}))
vi.mock('./essential-fields', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./essential-fields')>()
  return {
    ...actual,
    buildEssentialPrefill: vi.fn(async () => ({
      firm_name: 'Reddy Law Firm',
      client_name: 'Neil Bohr',
      fee_percentage: '33.33',
    })),
  }
})

import { prisma } from '../prisma'
import { renderFirmTemplateForLead } from './send-firm-template'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'firm-tpl-'))
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

async function writePlainPdf(name: string): Promise<string> {
  const doc = await PDFDocument.create()
  const page = doc.addPage([612, 792])
  page.drawText('Client signature:', { x: 50, y: 100, size: 12 })
  const file = path.join(tmp, name)
  fs.writeFileSync(file, await doc.save())
  return file
}

describe('renderFirmTemplateForLead placement guard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('rejects a firm PDF with no placed signature fields', async () => {
    const filePath = await writePlainPdf('no-fields.pdf')
    ;(prisma as any).firmTemplate.findFirst.mockResolvedValue({
      id: 'tpl1',
      name: 'Personal Injury Retainer Agreement',
      documentType: 'retainer',
      filePath,
      fileMime: 'application/pdf',
      fileName: 'retainer.pdf',
      body: null,
      signatureFields: null,
      isActive: true,
      lawFirmId: 'firm1',
    })

    await expect(
      renderFirmTemplateForLead({
        templateId: 'tpl1',
        lawFirmId: 'firm1',
        leadId: 'lead1',
        attorneyId: 'atty1',
        documentType: 'retainer',
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/Place signature fields/i),
    })
  })

  it('allows a firm PDF when signature fields are placed', async () => {
    const filePath = await writePlainPdf('with-fields.pdf')
    const fields = [
      {
        id: 'client_sig',
        page: 0,
        x: 0.1,
        y: 0.7,
        width: 0.3,
        height: 0.05,
        type: 'signature',
        signer: 'client',
        required: true,
      },
      {
        id: 'attorney_sig',
        page: 0,
        x: 0.1,
        y: 0.8,
        width: 0.3,
        height: 0.05,
        type: 'signature',
        signer: 'attorney',
        required: true,
      },
    ]
    ;(prisma as any).firmTemplate.findFirst.mockResolvedValue({
      id: 'tpl2',
      name: 'Personal Injury Retainer Agreement',
      documentType: 'retainer',
      filePath,
      fileMime: 'application/pdf',
      fileName: 'retainer.pdf',
      body: null,
      signatureFields: JSON.stringify(fields),
      isActive: true,
      lawFirmId: 'firm1',
    })

    const result = await renderFirmTemplateForLead({
      templateId: 'tpl2',
      lawFirmId: 'firm1',
      leadId: 'lead1',
      attorneyId: 'atty1',
      documentType: 'retainer',
    })
    expect(result.fieldMode).toBe('placed')
    expect(result.placedFields.some((f) => f.type === 'signature')).toBe(true)
    fs.rmSync(result.filePath, { force: true })
  })
})
