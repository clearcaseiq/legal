/**
 * ClearCaseIQ Sign happy-path smoke (PRS §16 style):
 * frozen PDF → field burn-in → certificate of completion.
 * Runs fully offline with mocked Prisma / object storage.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'
import { PDFDocument } from 'pdf-lib'

const {
  persistUpload,
  appendSignatureEvent,
  prisma,
} = vi.hoisted(() => {
  const persistUpload = vi.fn(async () => undefined)
  const appendSignatureEvent = vi.fn(async () => undefined)
  const prisma = {
    signatureFinalizationJob: {
      findUnique: vi.fn(),
      update: vi.fn(async (args: any) => ({
        id: args?.where?.id,
        attemptCount: 1,
        ...(args?.data || {}),
      })),
    },
    signatureEnvelope: {
      findUniqueOrThrow: vi.fn(),
      findUnique: vi.fn(async () => null),
      update: vi.fn(async () => ({})),
    },
    signatureFieldValue: {
      findMany: vi.fn(),
    },
    signatureDocument: {
      create: vi.fn(async (args: any) => args.data),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    signatureCertificate: {
      create: vi.fn(async (args: any) => args.data),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    retainerAgreement: {
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    documentEnvelope: {
      findUnique: vi.fn(async () => null),
      update: vi.fn(async (args: any) => ({
        id: args?.where?.id || 'de_1',
        leadId: 'lead_1',
        documentType: 'retainer',
        status: 'signed',
        signedFilePath: args?.data?.signedFilePath || null,
        title: 'Smoke',
        signerName: 'Alex',
        signerEmail: 'alex@example.com',
        clientSignedAt: new Date(),
      })),
    },
    evidenceFile: {
      findFirst: vi.fn(async () => ({ id: 'existing' })),
      create: vi.fn(),
    },
    leadSubmission: {
      findUnique: vi.fn(async () => null),
    },
    attorney: {
      findUnique: vi.fn(async () => null),
    },
  }
  return { persistUpload, appendSignatureEvent, prisma }
})

vi.mock('../object-storage', () => ({
  persistUpload: (...args: unknown[]) => persistUpload(...args),
  ensureLocalCopy: vi.fn(async () => false),
}))

vi.mock('./signature-events', () => ({
  appendSignatureEvent: (...args: unknown[]) => appendSignatureEvent(...args),
}))

vi.mock('../platform-notifications', () => ({
  deliverDirectNotification: vi.fn(async () => undefined),
}))

vi.mock('../case-notifications', () => ({
  notifyAttorneyInApp: vi.fn(async () => true),
}))

vi.mock('../case-opening', () => ({
  completeHipaaOpeningTaskIfSatisfied: vi.fn(async () => undefined),
}))

vi.mock('../hipaa-consent', () => ({
  recordHipaaConsent: vi.fn(async () => undefined),
}))

vi.mock('../prisma', () => ({ prisma }))

import { runSignFinalizationJob } from './sign-envelope-service'

async function writeMinimalPdf(filePath: string) {
  const doc = await PDFDocument.create()
  doc.addPage([612, 792])
  const bytes = Buffer.from(await doc.save())
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, bytes)
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

describe('ClearCaseIQ Sign happy-path smoke', () => {
  let tmpRoot: string
  let prevCwd: string

  beforeEach(() => {
    vi.clearAllMocks()
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cciq-sign-smoke-'))
    prevCwd = process.cwd()
    process.chdir(tmpRoot)
  })

  afterEach(() => {
    process.chdir(prevCwd)
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('seals a completed PDF and certificate of completion', async () => {
    const envelopeId = 'env_smoke_1'
    const frozenPath = path.join(tmpRoot, 'uploads', 'sign-envelopes', envelopeId, 'frozen.pdf')
    const frozenSha = await writeMinimalPdf(frozenPath)

    prisma.signatureFinalizationJob.findUnique.mockResolvedValue({
      id: 'job_1',
      envelopeId,
      status: 'queued',
      jobKey: `finalize:${envelopeId}`,
    })
    prisma.signatureEnvelope.findUniqueOrThrow.mockResolvedValue({
      id: envelopeId,
      lawFirmId: 'firm_1',
      title: 'Smoke Retainer',
      documentEnvelopeId: 'de_1',
      documents: [
        {
          kind: 'frozen',
          filePath: frozenPath,
          sha256: frozenSha,
        },
      ],
      fields: [
        {
          id: 'fld_name',
          fieldType: 'full_name',
          page: 0,
          x: 0.1,
          y: 0.1,
          width: 0.4,
          height: 0.04,
          frozenValue: 'Alex Plaintiff',
        },
      ],
      recipients: [
        {
          role: 'plaintiff',
          name: 'Alex Plaintiff',
          email: 'alex@example.com',
          signedAt: new Date(),
        },
        {
          role: 'attorney',
          name: 'Pat Attorney',
          email: 'pat@firm.test',
          signedAt: new Date(),
        },
      ],
      consents: [{ consentVersion: 'cciq-esign-consent-v1' }],
    })
    prisma.signatureFieldValue.findMany.mockResolvedValue([
      {
        valueText: 'Alex Plaintiff',
        valuePath: null,
        field: {
          id: 'fld_name',
          fieldType: 'full_name',
          page: 0,
          x: 0.1,
          y: 0.1,
          width: 0.4,
          height: 0.04,
          frozenValue: 'Alex Plaintiff',
        },
      },
    ])

    const result = await runSignFinalizationJob('job_1')
    expect(result).toBe('succeeded')

    const completedPath = path.join(tmpRoot, 'uploads', 'sign-envelopes', envelopeId, 'completed.pdf')
    const certPath = path.join(tmpRoot, 'uploads', 'sign-envelopes', envelopeId, 'certificate.pdf')
    expect(fs.existsSync(completedPath)).toBe(true)
    expect(fs.existsSync(certPath)).toBe(true)
    expect(fs.readFileSync(completedPath).subarray(0, 4).toString()).toBe('%PDF')
    expect(fs.readFileSync(certPath).subarray(0, 4).toString()).toBe('%PDF')

    expect(prisma.signatureEnvelope.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: envelopeId },
        data: expect.objectContaining({ status: 'COMPLETED' }),
      }),
    )
    expect(prisma.retainerAgreement.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ retainerStatus: 'EXECUTED' }),
      }),
    )
    expect(prisma.signatureCertificate.create).toHaveBeenCalled()
    expect(persistUpload).toHaveBeenCalled()
  })

  it('seals a plaintiff-only HIPAA authorization without requiring attorney or retainer row', async () => {
    const envelopeId = 'env_smoke_hipaa'
    const frozenPath = path.join(tmpRoot, 'uploads', 'sign-envelopes', envelopeId, 'frozen.pdf')
    const frozenSha = await writeMinimalPdf(frozenPath)

    prisma.signatureFinalizationJob.findUnique.mockResolvedValue({
      id: 'job_hipaa',
      envelopeId,
      status: 'queued',
      jobKey: `finalize:${envelopeId}`,
    })
    prisma.signatureEnvelope.findUniqueOrThrow.mockResolvedValue({
      id: envelopeId,
      lawFirmId: 'firm_1',
      title: 'Smoke HIPAA Authorization',
      documentEnvelopeId: 'de_hipaa',
      documents: [
        {
          kind: 'frozen',
          filePath: frozenPath,
          sha256: frozenSha,
        },
      ],
      fields: [
        {
          id: 'fld_sig',
          fieldType: 'signature',
          page: 0,
          x: 0.1,
          y: 0.7,
          width: 0.35,
          height: 0.06,
          frozenValue: null,
        },
      ],
      recipients: [
        {
          role: 'plaintiff',
          name: 'Alex Plaintiff',
          email: 'alex@example.com',
          signedAt: new Date(),
        },
      ],
      consents: [{ consentVersion: 'cciq-esign-consent-v1' }],
    })
    prisma.signatureFieldValue.findMany.mockResolvedValue([
      {
        valueText: null,
        valuePath: null,
        field: {
          id: 'fld_sig',
          fieldType: 'full_name',
          page: 0,
          x: 0.1,
          y: 0.7,
          width: 0.35,
          height: 0.06,
          frozenValue: 'Alex Plaintiff',
        },
      },
    ])
    prisma.retainerAgreement.updateMany.mockClear()
    prisma.documentEnvelope.update.mockImplementation(async (args: any) => ({
      id: args?.where?.id || 'de_hipaa',
      leadId: 'lead_1',
      documentType: 'hipaa_authorization',
      status: 'signed',
      signedFilePath: args?.data?.signedFilePath || null,
      title: 'Smoke HIPAA Authorization',
      signerName: 'Alex Plaintiff',
      signerEmail: 'alex@example.com',
      clientSignedAt: new Date(),
    }))
    prisma.leadSubmission.findUnique.mockResolvedValue({ assessmentId: 'assess_1' })
    prisma.documentEnvelope.findUnique.mockResolvedValue({
      id: 'de_hipaa',
      leadId: 'lead_1',
      documentType: 'hipaa_authorization',
      status: 'signed',
      signedFilePath: path.join(tmpRoot, 'uploads', 'sign-envelopes', envelopeId, 'completed.pdf'),
      title: 'Smoke HIPAA Authorization',
      signerName: 'Alex Plaintiff',
      signerEmail: 'alex@example.com',
    })
    prisma.signatureEnvelope.findUnique.mockResolvedValue({
      id: envelopeId,
      title: 'Smoke HIPAA Authorization',
      attorneyId: 'atty_1',
      leadId: 'lead_1',
      documentEnvelopeId: 'de_hipaa',
      template: { documentType: 'hipaa_authorization' },
      recipients: [],
    })

    const result = await runSignFinalizationJob('job_hipaa')
    expect(result).toBe('succeeded')

    const completedPath = path.join(tmpRoot, 'uploads', 'sign-envelopes', envelopeId, 'completed.pdf')
    const certPath = path.join(tmpRoot, 'uploads', 'sign-envelopes', envelopeId, 'certificate.pdf')
    expect(fs.existsSync(completedPath)).toBe(true)
    expect(fs.existsSync(certPath)).toBe(true)
    expect(prisma.signatureEnvelope.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: envelopeId },
        data: expect.objectContaining({ status: 'COMPLETED' }),
      }),
    )
    expect(prisma.documentEnvelope.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'de_hipaa' },
        data: expect.objectContaining({ status: 'signed', clientSignedAt: expect.any(Date) }),
      }),
    )
    // updateMany is harmless with zero matching retainer rows for Workstream B.
    expect(prisma.retainerAgreement.updateMany).toHaveBeenCalled()
    expect(prisma.signatureCertificate.create).toHaveBeenCalled()
  })
})
