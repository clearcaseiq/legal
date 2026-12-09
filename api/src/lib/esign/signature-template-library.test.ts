import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  signatureTemplate,
  signatureTemplateVersion,
  signatureTemplateDocument,
  signatureTemplateField,
  signatureEvent,
} = vi.hoisted(() => ({
  signatureTemplate: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  signatureTemplateVersion: {
    create: vi.fn(),
    update: vi.fn(),
    findUnique: vi.fn(),
  },
  signatureTemplateDocument: { create: vi.fn() },
  signatureTemplateField: { createMany: vi.fn(), deleteMany: vi.fn() },
  signatureEvent: { findFirst: vi.fn(), create: vi.fn() },
}))

vi.mock('../prisma', () => ({
  prisma: {
    signatureTemplate,
    signatureTemplateVersion,
    signatureTemplateDocument,
    signatureTemplateField,
    signatureEvent,
    $transaction: vi.fn(async (fn: any) =>
      fn({
        signatureTemplate,
        signatureTemplateVersion,
        signatureTemplateDocument,
        signatureTemplateField,
      }),
    ),
  },
}))

vi.mock('../object-storage', () => ({
  persistUpload: vi.fn(async () => undefined),
}))

vi.mock('./signature-events', () => ({
  appendSignatureEvent: vi.fn(async () => ({ id: 'evt', eventHash: 'abc' })),
}))

vi.mock('./clearcaseiq-sign-flags', () => ({
  isClearCaseIqSignHipaaEnabled: vi.fn(async () => false),
}))

import {
  SignTemplateError,
  createSignTemplate,
  serializeSignTemplate,
  updateSignTemplateMeta,
} from './signature-template-library'

describe('signature-template-library', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('serializes templates without exposing file paths', () => {
    const serialized = serializeSignTemplate({
      id: 't1',
      lawFirmId: 'firm1',
      name: 'Retainer',
      category: 'automobile',
      description: null,
      documentType: 'retainer',
      language: 'en',
      status: 'draft',
      isDefault: false,
      createdById: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      versions: [
        {
          id: 'v1',
          templateId: 't1',
          version: 1,
          status: 'draft',
          publishedAt: null,
          publishedById: null,
          sha256: null,
          createdAt: new Date(),
          documents: [
            {
              id: 'd1',
              versionId: 'v1',
              kind: 'original',
              fileName: 'r.pdf',
              filePath: '/secret/path/r.pdf',
              fileMime: 'application/pdf',
              fileSize: 10,
              pageCount: 1,
              sha256: 'aa',
              validationStatus: 'validated',
              validationNotes: null,
              createdAt: new Date(),
            },
          ],
          fields: [],
        },
      ],
    })
    expect(serialized.latestVersion?.documents[0].hasFile).toBe(true)
    expect((serialized.latestVersion?.documents[0] as any).filePath).toBeUndefined()
  })

  it('creates a template with an initial draft version', async () => {
    signatureTemplate.updateMany.mockResolvedValue({ count: 0 })
    signatureTemplate.create.mockResolvedValue({ id: 't1' })
    signatureTemplateVersion.create.mockResolvedValue({ id: 'v1', version: 1 })
    signatureTemplate.findFirst.mockResolvedValue({
      id: 't1',
      lawFirmId: 'firm1',
      name: 'Retainer',
      category: 'automobile',
      description: null,
      documentType: 'retainer',
      language: 'en',
      status: 'draft',
      isDefault: false,
      createdById: 'u1',
      createdAt: new Date(),
      updatedAt: new Date(),
      versions: [
        {
          id: 'v1',
          templateId: 't1',
          version: 1,
          status: 'draft',
          documents: [],
          fields: [],
          createdAt: new Date(),
        },
      ],
    })

    const created = await createSignTemplate({
      lawFirmId: 'firm1',
      createdById: 'u1',
      name: 'Retainer',
      category: 'automobile',
      documentType: 'retainer',
    })
    expect(created.id).toBe('t1')
    expect(signatureTemplateVersion.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ version: 1, status: 'draft' }) }),
    )
  })

  it('rejects edits to archived templates', async () => {
    signatureTemplate.findFirst.mockResolvedValue({
      id: 't1',
      lawFirmId: 'firm1',
      status: 'archived',
      versions: [],
    })
    await expect(
      updateSignTemplateMeta({ templateId: 't1', lawFirmId: 'firm1', name: 'Nope' }),
    ).rejects.toBeInstanceOf(SignTemplateError)
  })

  it('rejects HIPAA document types when Workstream B flag is off', async () => {
    await expect(
      createSignTemplate({
        lawFirmId: 'firm1',
        name: 'HIPAA',
        documentType: 'hipaa_authorization',
      }),
    ).rejects.toThrow(/CLEARCASEIQ_SIGN_HIPAA_ENABLED/)
  })
})
