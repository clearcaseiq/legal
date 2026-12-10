/**
 * Attach Sample_Retainer_Sridhar_Reddy.pdf as an active firm retainer template
 * for Sridhar Reddy / Reddy Law Firm (Firm Dashboard → Templates).
 *
 * Usage:
 *   pnpm exec tsx scripts/seed-sridhar-retainer-template.ts
 *
 * Optional:
 *   PDF_PATH=/path/to/Sample_Retainer_Sridhar_Reddy.pdf
 *   LAW_FIRM_ID=cmvx3v4w900ahkls9u7sojimr
 *   FIRM_SLUG=reddy-law-firm
 */
import { config } from 'dotenv'
import { resolve } from 'path'
import fs from 'fs'
import path from 'path'
import { PrismaClient } from '@prisma/client'

config({ path: resolve(__dirname, '../.env'), override: false })

const prisma = new PrismaClient()

const TEMPLATE_NAME = 'Personal Injury Retainer Agreement'
const DEFAULT_PDF_CANDIDATES = [
  process.env.PDF_PATH,
  resolve(__dirname, './fixtures/Sample_Retainer_Sridhar_Reddy.pdf'),
  resolve(__dirname, '../uploads/Sample_Retainer_Sridhar_Reddy.pdf'),
].filter(Boolean) as string[]

function resolvePdfPath(): string {
  for (const candidate of DEFAULT_PDF_CANDIDATES) {
    if (candidate && fs.existsSync(candidate)) return candidate
  }
  throw new Error(
    `Sample retainer PDF not found. Set PDF_PATH. Tried:\n${DEFAULT_PDF_CANDIDATES.join('\n')}`,
  )
}

async function findLawFirm() {
  if (process.env.LAW_FIRM_ID) {
    const byId = await prisma.lawFirm.findUnique({
      where: { id: process.env.LAW_FIRM_ID },
      select: { id: true, name: true, slug: true },
    })
    if (byId) return byId
  }

  const slug = process.env.FIRM_SLUG || 'reddy-law-firm'
  const bySlug = await prisma.lawFirm.findFirst({
    where: {
      OR: [
        { slug },
        { slug: { contains: 'reddy', mode: 'insensitive' } },
        { name: { contains: 'Reddy', mode: 'insensitive' } },
      ],
    },
    select: { id: true, name: true, slug: true },
  })
  if (bySlug) return bySlug

  const attorney = await prisma.attorney.findFirst({
    where: {
      OR: [
        { name: { contains: 'Sridhar Reddy', mode: 'insensitive' } },
        { name: { contains: 'Sridhar', mode: 'insensitive' } },
        { email: { contains: 'sridhar', mode: 'insensitive' } },
        { email: { contains: 'reddy', mode: 'insensitive' } },
      ],
    },
    include: { lawFirm: { select: { id: true, name: true, slug: true } } },
  })
  if (attorney?.lawFirm) return attorney.lawFirm
  if (attorney?.lawFirmId) {
    return prisma.lawFirm.findUniqueOrThrow({
      where: { id: attorney.lawFirmId },
      select: { id: true, name: true, slug: true },
    })
  }

  throw new Error('Could not find Sridhar Reddy / Reddy Law Firm. Set LAW_FIRM_ID or FIRM_SLUG.')
}

async function main() {
  const sourcePdf = resolvePdfPath()
  const firm = await findLawFirm()

  const uploadDir = path.join(process.cwd(), 'uploads', 'firm-templates')
  if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true })

  const storedName = `tpl-sridhar-reddy-retainer-${Date.now()}.pdf`
  const filePath = path.join(uploadDir, storedName)
  fs.copyFileSync(sourcePdf, filePath)
  const fileSize = fs.statSync(filePath).size

  const existing = await (prisma as any).firmTemplate.findFirst({
    where: {
      lawFirmId: firm.id,
      OR: [
        { name: { equals: TEMPLATE_NAME, mode: 'insensitive' } },
        { fileName: { equals: 'Sample_Retainer_Sridhar_Reddy.pdf', mode: 'insensitive' } },
      ],
    },
  })

  const payload = {
    category: 'onboarding',
    description:
      'Sample personal injury retainer for Sridhar Reddy, Esq. — ClearCaseIQ Sign testing (not legally binding).',
    documentType: 'retainer',
    body: null,
    fileName: 'Sample_Retainer_Sridhar_Reddy.pdf',
    filePath,
    fileMime: 'application/pdf',
    fileSize,
    isActive: true,
    signatureFields: null,
  }

  let template
  if (existing) {
    if (existing.filePath && existing.filePath !== filePath) {
      try {
        fs.unlinkSync(existing.filePath)
      } catch {
        /* best effort */
      }
    }
    template = await (prisma as any).firmTemplate.update({
      where: { id: existing.id },
      data: { ...payload, name: TEMPLATE_NAME },
    })
    console.log(`Updated existing template ${template.id}`)
  } else {
    template = await (prisma as any).firmTemplate.create({
      data: {
        lawFirmId: firm.id,
        name: TEMPLATE_NAME,
        sortOrder: 0,
        ...payload,
      },
    })
    console.log(`Created template ${template.id}`)
  }

  console.log(
    JSON.stringify(
      {
        lawFirmId: firm.id,
        firmName: firm.name,
        firmSlug: firm.slug,
        templateId: template.id,
        templateName: template.name,
        documentType: template.documentType,
        fileName: template.fileName,
        filePath: template.filePath,
        fileSize: template.fileSize,
        isActive: template.isActive,
        sourcePdf,
      },
      null,
      2,
    ),
  )
}

main()
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
