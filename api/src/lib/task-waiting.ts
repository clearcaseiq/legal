/**
 * "Waiting on others", derived from what the firm has asked for and not yet
 * received: an open document request (client, carrier, provider, witness) or
 * an envelope sent to the client and not yet signed. Nothing is stored on the
 * task; when the request is fulfilled or the envelope signed, the task stops
 * waiting by itself.
 */
import { prisma } from './prisma'

export type WaitingSignal = {
  /** Who the firm is waiting on, as shown to staff: "client", "State Farm", "Dr. Lin". */
  who: string
  what: string
  since: Date
}

/** Requested-document keys, as written to DocumentRequest.requestedDocs, to the work they answer. */
const DOC_WORK: Record<string, string[]> = {
  police_report: ['police_report'],
  medical_records: ['medical_records'],
  medical: ['medical_records'],
  bills: ['bills'],
  medical_bills: ['bills'],
  photos: ['photos'],
  injury_photos: ['photos'],
  scene_photos: ['photos'],
  video_footage: ['photos'],
  written_statement: ['witness_statements'],
  witness_statement: ['witness_statements'],
  wage_loss: ['wage_loss'],
  pay_stubs: ['wage_loss'],
  employer_letter: ['wage_loss', 'employer_info'],
  dec_page: ['defendant_policy_limits'],
}

const ENVELOPE_WORK: Record<string, string[]> = {
  retainer: ['send_retainer', 'confirm_retainer'],
  fee_agreement: ['send_retainer', 'confirm_retainer'],
  hipaa_authorization: ['hipaa'],
}

const DOC_LABEL: Record<string, string> = {
  police_report: 'police report',
  medical_records: 'medical records',
  bills: 'bills',
  medical_bills: 'bills',
  dec_page: 'declarations page',
}

export type WaitingRequest = {
  requestedDocs: string | null
  status: string
  targetType?: string | null
  recipientName?: string | null
  recipientRole?: string | null
  createdAt: Date
}

export type WaitingEnvelope = {
  documentType: string
  status: string
  title?: string | null
  clientSignedAt?: Date | null
  createdAt: Date
}

function parseDocs(raw: string | null): string[] {
  try {
    const parsed = JSON.parse(raw || '[]')
    return Array.isArray(parsed) ? parsed.map((d) => String(d)) : []
  } catch {
    return []
  }
}

/** Work key to the oldest outstanding thing it is waiting on. */
export function waitingSignals(requests: WaitingRequest[], envelopes: WaitingEnvelope[]): Map<string, WaitingSignal> {
  const out = new Map<string, WaitingSignal>()
  const add = (key: string, signal: WaitingSignal) => {
    const prior = out.get(key)
    if (!prior || signal.since < prior.since) out.set(key, signal)
  }
  for (const r of requests) {
    if (!['pending', 'partial'].includes(String(r.status).toLowerCase())) continue
    const toClient = (r.targetType || 'plaintiff') === 'plaintiff'
    const who = toClient ? 'client' : r.recipientName || r.recipientRole || 'third party'
    for (const doc of parseDocs(r.requestedDocs)) {
      for (const key of DOC_WORK[doc] ?? []) {
        add(key, { who, what: DOC_LABEL[doc] || doc.replace(/_/g, ' '), since: new Date(r.createdAt) })
      }
    }
  }
  for (const e of envelopes) {
    // Once the client has signed, what is left (the attorney's countersignature) is the firm's own work.
    if (!['sent', 'viewed'].includes(String(e.status).toLowerCase()) || e.clientSignedAt) continue
    for (const key of ENVELOPE_WORK[e.documentType] ?? []) {
      add(key, { who: 'client', what: `signature on ${e.title || e.documentType.replace(/_/g, ' ')}`, since: new Date(e.createdAt) })
    }
  }
  return out
}

export async function loadWaitingSignals(leadId: string): Promise<Map<string, WaitingSignal>> {
  const [requests, envelopes] = await Promise.all([
    prisma.documentRequest
      .findMany({
        where: { leadId, status: { in: ['pending', 'partial'] } },
        select: { requestedDocs: true, status: true, targetType: true, recipientName: true, recipientRole: true, createdAt: true },
      })
      .catch(() => [] as WaitingRequest[]),
    prisma.documentEnvelope
      .findMany({
        where: { leadId, status: { in: ['sent', 'viewed'] } },
        select: { documentType: true, status: true, title: true, clientSignedAt: true, createdAt: true },
      })
      .catch(() => [] as WaitingEnvelope[]),
  ])
  return waitingSignals(requests, envelopes)
}

/** The first of a task's work keys that is waiting on someone outside the firm. */
export function waitingFor(keys: string[], signals: Map<string, WaitingSignal>): WaitingSignal | null {
  for (const key of keys) {
    const signal = signals.get(key)
    if (signal) return signal
  }
  return null
}
