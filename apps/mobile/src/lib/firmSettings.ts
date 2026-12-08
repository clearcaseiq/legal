import { phoneError } from './attorneyProfile'
import type { FirmTemplate, WelcomePacketContents } from './firmApi'

export type FirmForm = {
  name: string
  primaryEmail: string
  phone: string
  website: string
  address: string
  city: string
  state: string
  zip: string
}

export const EMPTY_FIRM_FORM: FirmForm = { name: '', primaryEmail: '', phone: '', website: '', address: '', city: '', state: '', zip: '' }

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** Same as app/src/lib/website.ts: bare domains get https://, a lone scheme clears. */
export function withWebsiteProtocol(value: string): string {
  const trimmed = value.trim()
  if (!trimmed || trimmed === 'https://' || trimmed === 'http://') return ''
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  return `https://${trimmed.replace(/^\/+/, '')}`
}

export function firmFormError(form: FirmForm): string | null {
  if (!form.name.trim()) return 'Firm name is required.'
  if (form.primaryEmail.trim() && !EMAIL.test(form.primaryEmail.trim())) return 'Please enter a valid email address.'
  return phoneError(form.phone)
}

export function firmFormPayload(form: FirmForm) {
  return {
    name: form.name.trim(),
    primaryEmail: form.primaryEmail.trim() || null,
    phone: form.phone.trim() || null,
    website: withWebsiteProtocol(form.website) || null,
    address: form.address.trim() || null,
    city: form.city.trim() || null,
    state: form.state.trim() || null,
    zip: form.zip.trim() || null,
  }
}

/** Firm admins, or anyone granted Manage firm, may edit firm settings. */
export function canEditFirm(role: string | undefined, permissions: string[] | undefined): boolean {
  return role === 'firm_admin' || (permissions || []).includes('manage_users')
}

/** Only templates that can be sent for signature: a PDF, or body text rendered to one. */
export function sendableTemplates(templates: FirmTemplate[]): FirmTemplate[] {
  return templates.filter((t) => t.isActive && (t.isPdf || Boolean(t.body?.trim())))
}

export function packetCount(packet: WelcomePacketContents, sendable: FirmTemplate[]): number {
  return (packet.retainer ? 1 : 0) + (packet.hipaa ? 1 : 0) + packet.templateIds.filter((id) => sendable.some((t) => t.id === id)).length
}

/** Blank means the platform default (33.33%); otherwise 0 < pct <= 100. */
export function parseDefaultFee(text: string): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = text.trim()
  if (!trimmed) return { ok: true, value: null }
  const pct = Number(trimmed)
  if (!(Number.isFinite(pct) && pct > 0 && pct <= 100)) return { ok: false, error: 'Enter a percentage between 0 and 100.' }
  return { ok: true, value: pct }
}
