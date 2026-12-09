/**
 * Firm access helpers for ClearCaseIQ Sign routes.
 */
import { prisma } from '../prisma'
import { firmAllows, resolveFirmAccess, type FirmAccess } from '../firm-access'

export async function resolveSignFirmAccess(req: any): Promise<FirmAccess | null> {
  if (!req.user?.id && !req.user?.email) return null
  return resolveFirmAccess(prisma as any, {
    id: req.user?.id || null,
    email: req.user?.email || null,
  })
}

export function canManageSignTemplates(access: FirmAccess): boolean {
  return firmAllows(access, ['manage_documents', 'manage_users'])
}
