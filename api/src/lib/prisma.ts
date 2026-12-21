import { PrismaClient } from '@prisma/client'
import { caseTaskSlotMiddleware } from './task-work-slot'

declare global {
  var __prisma: PrismaClient | undefined
}

function createClient(): PrismaClient {
  const client = new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['query', 'error', 'warn'] : ['error'],
  })
  client.$use(caseTaskSlotMiddleware(client))
  return client
}

export const prisma = globalThis.__prisma || createClient()

if (process.env.NODE_ENV !== 'production') {
  globalThis.__prisma = prisma
}

// Graceful shutdown
process.on('beforeExit', async () => {
  await prisma.$disconnect()
})
