/**
 * ClearCaseIQ Sign template field model (Milestone A5 / FR-003–004).
 * Coordinates are page fractions (zoom-independent), matching FirmTemplate.
 */
import { z } from 'zod'
import { prisma } from '../prisma'
import { requiresCountersign } from './signature-fields'
import { SignTemplateError } from './signature-template-library'
import { appendSignatureEvent } from './signature-events'

export const SIGN_FIELD_TYPES = [
  'signature',
  'initials',
  'full_name',
  'first_name',
  'last_name',
  'email',
  'phone',
  'address',
  'date_signed',
  'date',
  'text',
  'number',
  'checkbox',
  'radio',
  'dropdown',
  'case_number',
  'attorney_name',
  'firm_name',
  'fee_percentage',
] as const

export type SignFieldType = (typeof SIGN_FIELD_TYPES)[number]

export const SIGN_RECIPIENT_ROLES = [
  'plaintiff',
  'attorney',
  'additional_client',
  'representative',
  'guardian',
  'additional_attorney',
  'cc',
] as const

export type SignRecipientRole = (typeof SIGN_RECIPIENT_ROLES)[number]

/** Roles that may have interactive signing fields (not carbon-copy). */
export const SIGNING_RECIPIENT_ROLES = SIGN_RECIPIENT_ROLES.filter((r) => r !== 'cc')

/**
 * Roles ClearCaseIQ Sign can actually send today (plaintiff + optional attorney countersign).
 * Extra roles remain in the schema for forward compatibility but are rejected on save/publish/send.
 */
export const SUPPORTED_SEND_ROLES = ['plaintiff', 'attorney'] as const
export type SupportedSendRole = (typeof SUPPORTED_SEND_ROLES)[number]

export const UNSUPPORTED_SEND_ROLE_MESSAGE =
  'Only plaintiff and attorney fields are supported for ClearCaseIQ Sign. Reassign additional client, representative, guardian, or additional attorney fields.'

const signFieldSchema = z.object({
  id: z.string().min(1).max(64),
  fieldKey: z.string().min(1).max(80).optional(),
  fieldType: z.enum(SIGN_FIELD_TYPES),
  page: z.number().int().min(0).max(999),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0.01).max(1),
  height: z.number().min(0.01).max(1),
  recipientRole: z.enum(SIGN_RECIPIENT_ROLES),
  required: z.boolean().default(true),
  readOnly: z.boolean().default(false),
  label: z.string().max(120).optional(),
  dataMappingKey: z.string().max(120).nullable().optional(),
  configJson: z.string().max(4000).nullable().optional(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
})

export type SignTemplateFieldInput = z.infer<typeof signFieldSchema>

export const MAX_SIGN_TEMPLATE_FIELDS = 200

export function validateSignTemplateFields(
  raw: unknown,
  ctx: { pageCount: number; documentType: string | null | undefined },
): { fields: SignTemplateFieldInput[] } | { error: string } {
  const parsed = z.array(signFieldSchema).max(MAX_SIGN_TEMPLATE_FIELDS).safeParse(raw)
  if (!parsed.success) return { error: 'Some fields are not valid. Reload the editor and try again.' }
  const fields = parsed.data
  // Empty layouts are allowed while drafting; publish uses requirePublishReady.
  if (fields.length === 0) return { fields }

  const ids = new Set<string>()
  for (const field of fields) {
    if (ids.has(field.id)) return { error: 'Two fields share an id. Reload the editor and try again.' }
    ids.add(field.id)
    if (field.recipientRole === 'cc') {
      return { error: 'Carbon-copy recipients cannot have signing fields.' }
    }
    if (!(SUPPORTED_SEND_ROLES as readonly string[]).includes(field.recipientRole)) {
      return { error: UNSUPPORTED_SEND_ROLE_MESSAGE }
    }
    if (field.page >= ctx.pageCount) {
      return { error: `A field is on page ${field.page + 1}, but the document has ${ctx.pageCount}.` }
    }
    if (field.x + field.width > 1.001 || field.y + field.height > 1.001) {
      return { error: `A field on page ${field.page + 1} runs off the edge of the page.` }
    }
    if ((field.fieldType === 'radio' || field.fieldType === 'dropdown') && field.configJson) {
      try {
        const cfg = JSON.parse(field.configJson)
        if (!Array.isArray(cfg?.options) || cfg.options.length < 1) {
          return { error: `Field "${field.label || field.fieldType}" needs at least one option.` }
        }
      } catch {
        return { error: `Field "${field.label || field.fieldType}" has invalid options.` }
      }
    }
  }

  const countersigned = requiresCountersign(ctx.documentType)
  if (!countersigned && fields.some((f) => f.recipientRole === 'attorney' || f.recipientRole === 'additional_attorney')) {
    return { error: 'Only retainers and fee agreements are countersigned, so attorney fields can only go on those.' }
  }
  if (!fields.some((f) => f.recipientRole === 'plaintiff' && f.fieldType === 'signature')) {
    return { error: 'Place at least one plaintiff signature field.' }
  }
  if (countersigned && !fields.some((f) => f.recipientRole === 'attorney' && f.fieldType === 'signature')) {
    return { error: 'Retainers and fee agreements need an attorney signature field as well.' }
  }
  const isAuth =
    ctx.documentType === 'hipaa_authorization' || ctx.documentType === 'police_report_authorization'
  if (isAuth) {
    const hasDate = fields.some(
      (f) =>
        f.recipientRole === 'plaintiff' &&
        (f.fieldType === 'date_signed' ||
          f.fieldType === 'date' ||
          /date|expir/i.test(String(f.label || ''))),
    )
    if (!hasDate) {
      return {
        error: 'HIPAA / police authorizations need a plaintiff date (or date signed) field before publishing.',
      }
    }
  }
  return { fields }
}

/** Hard gate used by publish — empty layouts are not sendable. */
export function requirePublishReadyFields(
  rawFields: unknown,
  ctx: { pageCount: number; documentType: string | null | undefined },
): { fields: SignTemplateFieldInput[] } | { error: string } {
  const result = validateSignTemplateFields(rawFields, ctx)
  if ('error' in result) return result
  if (result.fields.length === 0) {
    return { error: 'Place signature fields on the template before publishing.' }
  }
  return result
}

export async function saveSignTemplateFields(params: {
  templateId: string
  lawFirmId: string
  actorId?: string | null
  fields: unknown
  versionId?: string | null
}) {
  const template = await prisma.signatureTemplate.findFirst({
    where: { id: params.templateId, lawFirmId: params.lawFirmId },
    include: {
      versions: {
        orderBy: { version: 'desc' },
        include: { documents: true },
      },
    },
  })
  if (!template) throw new SignTemplateError('Template not found', 404)
  if (template.status === 'archived') throw new SignTemplateError('Archived templates cannot be edited', 409)

  let draft = params.versionId
    ? template.versions.find((v) => v.id === params.versionId)
    : template.versions.find((v) => v.status === 'draft')
  if (!draft) throw new SignTemplateError('No draft version to edit. Create a new version first.', 404)
  if (draft.status !== 'draft') {
    throw new SignTemplateError('Published versions are immutable. Create a new draft version first.', 409)
  }

  const pdfDoc =
    draft.documents.find((d) => d.kind === 'original' && d.validationStatus === 'validated') ||
    draft.documents.find((d) => d.validationStatus === 'validated')
  if (!pdfDoc) {
    throw new SignTemplateError('Upload and validate a PDF before placing fields.', 400)
  }
  const pageCount = pdfDoc.pageCount || 1

  const result = validateSignTemplateFields(params.fields, {
    pageCount,
    documentType: template.documentType,
  })
  if ('error' in result) throw new SignTemplateError(result.error, 400)

  await prisma.$transaction(async (tx) => {
    await tx.signatureTemplateField.deleteMany({ where: { versionId: draft!.id } })
    for (const [index, f] of result.fields.entries()) {
      await tx.signatureTemplateField.create({
        data: {
          id: f.id,
          versionId: draft!.id,
          fieldKey: f.fieldKey || f.id,
          fieldType: f.fieldType,
          page: f.page,
          x: f.x,
          y: f.y,
          width: f.width,
          height: f.height,
          recipientRole: f.recipientRole,
          required: f.required,
          readOnly: f.readOnly,
          label: f.label || null,
          dataMappingKey: f.dataMappingKey || null,
          configJson: f.configJson || null,
          sortOrder: f.sortOrder ?? index,
        },
      })
    }
  })

  await appendSignatureEvent({
    eventType: 'TEMPLATE_FIELDS_SAVED',
    lawFirmId: params.lawFirmId,
    actorType: 'user',
    actorId: params.actorId || null,
    documentVersion: String(draft.version),
    metadata: { templateId: template.id, versionId: draft.id, fieldCount: result.fields.length },
  }).catch(() => undefined)

  const fields = await prisma.signatureTemplateField.findMany({
    where: { versionId: draft.id },
    orderBy: { sortOrder: 'asc' },
  })
  return { versionId: draft.id, fields: fields.map(serializeDbField) }
}

function serializeDbField(row: {
  id: string
  fieldKey: string
  fieldType: string
  page: number
  x: number
  y: number
  width: number
  height: number
  recipientRole: string
  required: boolean
  readOnly: boolean
  label: string | null
  dataMappingKey: string | null
  configJson: string | null
  sortOrder: number
}) {
  return {
    id: row.id,
    fieldKey: row.fieldKey,
    fieldType: row.fieldType,
    page: row.page,
    x: row.x,
    y: row.y,
    width: row.width,
    height: row.height,
    recipientRole: row.recipientRole,
    required: row.required,
    readOnly: row.readOnly,
    label: row.label,
    dataMappingKey: row.dataMappingKey,
    configJson: row.configJson,
    sortOrder: row.sortOrder,
  }
}

export async function listSignTemplateFields(params: {
  templateId: string
  lawFirmId: string
  versionId?: string | null
}) {
  const template = await prisma.signatureTemplate.findFirst({
    where: { id: params.templateId, lawFirmId: params.lawFirmId },
    include: { versions: { orderBy: { version: 'desc' }, include: { fields: { orderBy: { sortOrder: 'asc' } } } } },
  })
  if (!template) throw new SignTemplateError('Template not found', 404)
  const version = params.versionId
    ? template.versions.find((v) => v.id === params.versionId)
    : template.versions.find((v) => v.status === 'draft') || template.versions[0]
  if (!version) return { versionId: null, fields: [] as ReturnType<typeof serializeDbField>[] }
  return { versionId: version.id, fields: version.fields.map(serializeDbField) }
}
