/**
 * ClearCaseIQ Sign template categories (FR-002).
 * Keys are stable; labels are UI-facing.
 */
export const SIGN_TEMPLATE_CATEGORIES = [
  { key: 'general_personal_injury', label: 'General personal injury' },
  { key: 'automobile', label: 'Automobile accident' },
  { key: 'truck', label: 'Truck accident' },
  { key: 'motorcycle', label: 'Motorcycle accident' },
  { key: 'pedestrian', label: 'Pedestrian accident' },
  { key: 'premises', label: 'Premises liability' },
  { key: 'medical_malpractice', label: 'Medical malpractice' },
  { key: 'product_liability', label: 'Product liability' },
  { key: 'wrongful_death', label: 'Wrongful death' },
  { key: 'other', label: 'Other' },
] as const

export type SignTemplateCategoryKey = (typeof SIGN_TEMPLATE_CATEGORIES)[number]['key']

const CATEGORY_KEYS = new Set<string>(SIGN_TEMPLATE_CATEGORIES.map((c) => c.key))

/** Document types for ClearCaseIQ Sign templates (A + B). */
export const SIGN_TEMPLATE_DOCUMENT_TYPES = [
  'retainer',
  'fee_agreement',
  'other',
  'hipaa_authorization',
  'police_report_authorization',
] as const
export type SignTemplateDocumentType = (typeof SIGN_TEMPLATE_DOCUMENT_TYPES)[number]

export function normalizeSignCategory(raw: unknown): SignTemplateCategoryKey {
  const key = String(raw || '').trim()
  if (CATEGORY_KEYS.has(key)) return key as SignTemplateCategoryKey
  return 'other'
}

export function normalizeSignDocumentType(raw: unknown): SignTemplateDocumentType | null {
  if (raw == null || raw === '') return null
  const value = String(raw).trim()
  if ((SIGN_TEMPLATE_DOCUMENT_TYPES as readonly string[]).includes(value)) {
    return value as SignTemplateDocumentType
  }
  throw new Error(`Unsupported document type "${value}" for ClearCaseIQ Sign templates.`)
}

export function normalizeSignLanguage(raw: unknown): string {
  const lang = String(raw || 'en').trim().toLowerCase()
  if (!/^[a-z]{2}(-[a-z0-9]+)?$/i.test(lang)) return 'en'
  return lang
}
