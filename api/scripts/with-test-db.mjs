/**
 * Runs the database-backed suites against a private PostgreSQL server that is
 * created for the run and deleted afterwards.
 *
 *   node scripts/with-test-db.mjs [vitest file filters]
 *
 * It listens only on 127.0.0.1, on a free port, from a temporary directory, so
 * it cannot touch an installed PostgreSQL service, shared QA or production.
 * Set PG_BIN if the PostgreSQL programs are not found automatically.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const apiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const exe = process.platform === 'win32' ? '.exe' : ''
const bin = [
  process.env.PG_BIN,
  ...[17, 16, 15, 14].flatMap((v) => [`C:\\Program Files\\PostgreSQL\\${v}\\bin`, `/usr/lib/postgresql/${v}/bin`]),
].find((dir) => dir && existsSync(path.join(dir, `initdb${exe}`)))
if (!bin) throw new Error('PostgreSQL programs not found. Set PG_BIN.')
const pg = (name, args) => execFileSync(path.join(bin, name + exe), args, { stdio: ['ignore', 'ignore', 'inherit'] })

const port = await new Promise((resolve, reject) => {
  const server = net.createServer()
  server.on('error', reject)
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => resolve(port))
  })
})

const root = mkdtempSync(path.join(os.tmpdir(), 'clearcaseiq-test-db-'))
const data = path.join(root, 'data')
const database = 'clearcaseiq_lineage_qa' // the name the lineage suite insists on
const url = `postgresql://test@127.0.0.1:${port}/${database}`
let code = 1
let started = false
try {
  pg('initdb', ['-D', data, '-U', 'test', '-A', 'trust', '-E', 'UTF8', '--no-sync'])
  pg('pg_ctl', ['-D', data, '-l', path.join(root, 'log.txt'), '-w', '-o', `-p ${port} -c listen_addresses=127.0.0.1`, 'start'])
  started = true
  pg('createdb', ['-h', '127.0.0.1', '-p', String(port), '-U', 'test', database])
  const env = {
    ...process.env,
    DATABASE_URL: url,
    LINEAGE_QA_DATABASE_URL: url,
    RUN_LINEAGE_POSTGRES_QA: 'true',
    DEMAND_LOCK_PG_URL: url,
    IMPACT_TEST_ADMIN_URL: url,
    IMPACT_TEST_PSQL: path.join(bin, `psql${exe}`),
  }
  const run = (script, args) => spawnSync(process.execPath, [script, ...args], { cwd: apiDir, env, stdio: 'inherit' }).status ?? 1
  const find = (rel) => [path.join(apiDir, 'node_modules', rel), path.join(apiDir, '..', 'node_modules', rel)].find(existsSync)
  code = run(find('prisma/build/index.js'), ['db', 'push', '--skip-generate'])
  if (code === 0) {
    const filters = process.argv.slice(2)
    code = run(find('vitest/vitest.mjs'), ['run', ...(filters.length ? filters : ['postgres.test', 'pg.test'])])
  }
} finally {
  if (started) pg('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop'])
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
process.exit(code)
