import { backfillCaseOutcomes } from '../src/lib/case-outcome-backfill'
import { prisma } from '../src/lib/prisma'

async function main() {
  const apply = process.argv.includes('--apply')
  const limitArg = process.argv.find((arg) => arg.startsWith('--limit='))
  const limit = limitArg ? Number(limitArg.slice('--limit='.length)) : undefined
  if (limit != null && (!Number.isInteger(limit) || limit <= 0)) {
    throw new Error('--limit must be a positive integer')
  }
  const result = await backfillCaseOutcomes({ dryRun: !apply, limit })
  console.log(JSON.stringify(result, null, 2))
  if (!apply) console.log('Dry run only. Re-run with --apply to write outcomes.')
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
