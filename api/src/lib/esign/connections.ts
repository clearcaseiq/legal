/**
 * Firm-owned e-signature credentials (BYO Dropbox Sign).
 *
 * ClearCaseIQ Sign stays the platform default. Firms that prefer Dropbox Sign
 * can store their own API key so envelopes bill to their Dropbox account.
 * Secrets reuse the CMS AES-256-GCM helper.
 */
import type { ESignConnection } from '@prisma/client'
import { prisma } from '../prisma'
import { logger } from '../logger'
import { decryptSecret, encryptSecret } from '../cms/crypto'
import { verifyDropboxSignApiKey } from './dropbox-sign'

export type ESignConnectionProvider = 'dropbox_sign'

export type ESignConnectionView = {
  id: string
  provider: string
  status: string
  externalAccountEmail: string | null
  lastError: string | null
  createdAt: Date
  updatedAt: Date
  /** True when this firm has a usable key (not the platform env fallback). */
  hasFirmKey: boolean
}

export function toESignConnectionView(row: ESignConnection): ESignConnectionView {
  return {
    id: row.id,
    provider: row.provider,
    status: row.status,
    externalAccountEmail: row.externalAccountEmail,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    hasFirmKey: Boolean(row.apiKeyEncrypted) && row.status === 'connected',
  }
}

export async function listESignConnections(lawFirmId: string): Promise<ESignConnectionView[]> {
  const rows = await prisma.eSignConnection.findMany({
    where: { lawFirmId },
    orderBy: { createdAt: 'asc' },
  })
  return rows.map(toESignConnectionView)
}

export async function getESignConnection(
  lawFirmId: string,
  provider: ESignConnectionProvider,
): Promise<ESignConnection | null> {
  return prisma.eSignConnection.findUnique({
    where: { lawFirmId_provider: { lawFirmId, provider } },
  })
}

/**
 * Resolve the Dropbox Sign API key for a firm.
 * Prefer the firm's connected key; fall back to the host DROPBOX_SIGN_API_KEY
 * so existing platform-paid setups keep working until firms migrate.
 */
export async function resolveDropboxApiKeyForFirm(
  lawFirmId?: string | null,
): Promise<string | null> {
  if (lawFirmId) {
    try {
      const conn = await getESignConnection(lawFirmId, 'dropbox_sign')
      if (conn?.status === 'connected' && conn.apiKeyEncrypted) {
        const key = decryptSecret(conn.apiKeyEncrypted)
        if (key) return key
      }
    } catch (error) {
      logger.warn('Dropbox Sign firm key resolve failed; trying host env', {
        lawFirmId,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return process.env.DROPBOX_SIGN_API_KEY || null
}

/** True when the firm has its own Dropbox key connected (not only host env). */
export async function firmHasDropboxSignConnection(lawFirmId?: string | null): Promise<boolean> {
  if (!lawFirmId) return false
  try {
    const conn = await getESignConnection(lawFirmId, 'dropbox_sign')
    return Boolean(conn?.status === 'connected' && conn.apiKeyEncrypted)
  } catch (error) {
    logger.warn('Dropbox Sign connection lookup failed', {
      lawFirmId,
      error: error instanceof Error ? error.message : String(error),
    })
    return false
  }
}

/**
 * All Dropbox API keys that might have signed a webhook HMAC
 * (platform env + every connected firm key). Deduped.
 */
export async function listDropboxSignApiKeysForWebhookVerification(): Promise<string[]> {
  const keys: string[] = []
  const envKey = process.env.DROPBOX_SIGN_API_KEY
  if (envKey) keys.push(envKey)

  try {
    const rows = await prisma.eSignConnection.findMany({
      where: { provider: 'dropbox_sign', status: 'connected', apiKeyEncrypted: { not: null } },
      select: { apiKeyEncrypted: true },
      take: 500,
    })
    for (const row of rows) {
      const key = decryptSecret(row.apiKeyEncrypted)
      if (key && !keys.includes(key)) keys.push(key)
    }
  } catch (error) {
    logger.warn('Dropbox Sign webhook key list failed; using host env only', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
  return keys
}

export async function upsertDropboxSignConnection(params: {
  lawFirmId: string
  apiKey: string
  createdByUserId?: string | null
}): Promise<ESignConnection> {
  const apiKey = params.apiKey.trim()
  if (!apiKey) throw new Error('A Dropbox Sign API key is required')

  const verified = await verifyDropboxSignApiKey(apiKey)
  const encrypted = encryptSecret(apiKey)
  if (!encrypted) throw new Error('Failed to encrypt Dropbox Sign API key')

  return prisma.eSignConnection.upsert({
    where: {
      lawFirmId_provider: { lawFirmId: params.lawFirmId, provider: 'dropbox_sign' },
    },
    create: {
      lawFirmId: params.lawFirmId,
      provider: 'dropbox_sign',
      apiKeyEncrypted: encrypted,
      externalAccountId: verified.accountId,
      externalAccountEmail: verified.email,
      status: 'connected',
      lastError: null,
      createdByUserId: params.createdByUserId || null,
    },
    update: {
      apiKeyEncrypted: encrypted,
      externalAccountId: verified.accountId,
      externalAccountEmail: verified.email,
      status: 'connected',
      lastError: null,
      createdByUserId: params.createdByUserId || null,
    },
  })
}

export async function disconnectESignConnection(
  lawFirmId: string,
  connectionId: string,
): Promise<void> {
  const conn = await prisma.eSignConnection.findUnique({ where: { id: connectionId } })
  if (!conn || conn.lawFirmId !== lawFirmId) {
    throw new Error('Connection not found')
  }
  await prisma.eSignConnection.delete({ where: { id: connectionId } })
}
