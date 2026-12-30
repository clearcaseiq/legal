import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

// This runner never reads DATABASE_URL or connects to an existing cluster.
// PG_BIN may point to a local PostgreSQL installation.
const dir = mkdtempSync(path.join(os.tmpdir(), 'clearcaseiq-case-ai-'))
const cwd = fileURLToPath(new URL('../', import.meta.url))
const data = path.join(dir, 'data')
const pwfile = path.join(dir, 'password')
const password = randomBytes(24).toString('hex')
const bin = (name) => {
  const filename = process.platform === 'win32' ? `${name}.exe` : name
  return process.env.PG_BIN ? path.join(process.env.PG_BIN, filename) : filename
}
const call = (name, args, opts = {}) => {
  const result = spawnSync(name, args, { stdio: 'inherit', cwd, ...opts })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${path.basename(name)} failed (${result.status})`)
}
let server
let exited
try {
  writeFileSync(pwfile, `${password}\n`, { mode: 0o600 })
  call(bin('initdb'), ['-D', data, '-U', 'test_admin', '-A', 'scram-sha-256', '--pwfile', pwfile, '--no-locale', '--encoding=UTF8'])
  const listener = net.createServer()
  await new Promise((resolve, reject) => {
    listener.once('error', reject)
    listener.listen(0, '127.0.0.1', resolve)
  })
  const { port } = listener.address()
  await new Promise((resolve) => listener.close(resolve))
  const base = `postgresql://test_admin:${password}@127.0.0.1:${port}/`
  server = spawn(bin('postgres'), ['-D', data, '-h', '127.0.0.1', '-p', String(port)], { cwd, stdio: 'ignore' })
  exited = new Promise((resolve, reject) => {
    server.once('error', reject)
    server.once('exit', resolve)
  })
  const test = async () => {
    for (let i = 0; i < 50; i++) {
      const client = new pg.Client({ connectionString: `${base}postgres`, connectionTimeoutMillis: 5000 })
      try {
        await client.connect()
        await client.query('CREATE DATABASE case_ai_test')
        return
      } catch (error) {
        if (error.code === '42P04') return
        if (error.code !== 'ECONNREFUSED' && error.code !== '57P03' && error.message !== 'timeout expired') throw error
        await new Promise((resolve) => setTimeout(resolve, 200))
      } finally {
        await client.end().catch(() => undefined)
      }
    }
    throw new Error('Temporary PostgreSQL did not become ready')
  }
  await Promise.race([test(), exited.then(() => { throw new Error('Temporary PostgreSQL exited') })])
  call(process.execPath, [
    '../node_modules/vitest/vitest.mjs', 'run', 'src/lib/case-ai-jobs.test.ts',
    'src/lib/case-coach-task-sync-queue.test.ts',
  ], { env: { ...process.env, CASE_AI_TEST_DATABASE_URL: `${base}case_ai_test` } })
  if (process.argv.includes('--schema-sync')) {
    // The deploy entrypoint uses db push; the historical migration lock belongs
    // to the old MySQL datasource. Rehearse the same additive schema sync.
    const original = spawnSync('git', ['show', 'origin/main:api/prisma/schema.prisma'], { cwd, encoding: 'utf8' })
    if (original.status !== 0 || !original.stdout) throw new Error('Cannot read the baseline Prisma schema')
    const baseline = path.join(dir, 'baseline.prisma')
    writeFileSync(baseline, original.stdout)
    const env = { ...process.env, DATABASE_URL: `${base}case_ai_test`, DIRECT_URL: `${base}case_ai_test` }
    const prisma = '../node_modules/prisma/build/index.js'
    call(process.execPath, [prisma, 'db', 'push', '--skip-generate', '--schema', baseline], { env })
    call(process.execPath, [prisma, 'db', 'push', '--skip-generate'], { env })
  }
} finally {
  if (server?.pid && server.exitCode === null) {
    spawnSync(bin('pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop'], { cwd, stdio: 'ignore' })
    if (server.exitCode === null) server.kill()
    await exited.catch(() => undefined)
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
}
