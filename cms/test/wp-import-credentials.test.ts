import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getPayload } from 'payload'
import config from '../src/payload.config'
import { isLocalDatabase, writes } from '../tools/wp-import'
import { hashOf, planHash, type Plan } from '../../web/tools/wp-import/plan-schema'

// The importer's command line, against a real database, handed something that looks like a credential. All values are made up at run time.
const cms = join(import.meta.dir, '..')
const read = (name: string) => JSON.parse(readFileSync(join(import.meta.dir, 'fixtures', name), 'utf8'))
const original: Plan = read('wp-import-plan.synthetic.json')
const directory = mkdtempSync(join(tmpdir(), 'terrace-wp-credentials-'))
const nonlocal = isLocalDatabase(process.env.DATABASE_URI) ? [] : ['--allow-nonlocal-database']
const fake = ['Zq7v', 'K2mP', '9xLw'].join('')
let payload: Awaited<ReturnType<typeof getPayload>>

const file = (name: string, value: unknown) => { const path = join(directory, name); writeFileSync(path, JSON.stringify(value), { mode: 0o600 }); return path }
const run = (args: string[], env = process.env as Record<string, string>) => {
  const confirm = nonlocal.length && writes(args[0], new Set(args)) ? ['--confirm-production'] : []
  const result = Bun.spawnSync(['bun', 'tools/wp-import.ts', ...args, ...nonlocal, ...confirm], { cwd: cms, env, stdout: 'pipe', stderr: 'pipe' })
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() }
}
async function counts() {
  const out: number[] = []
  for (const collection of ['media', 'events', 'newsletters', 'posts', 'pages', 'initiatives', 'redirects', 'menus', 'wp-import-runs', 'wp-import-journal'] as const) out.push((await payload.count({ collection, overrideAccess: true })).totalDocs)
  return out
}
function withTitle(title: string): Plan {
  const docs = original.docs.map((doc, index) => {
    if (index !== original.docs.length - 1) return doc
    const data = { ...doc.data, title }
    return { ...doc, data, targetHash: hashOf({ data, refs: doc.refs }) }
  })
  const { planSha256: _, ...rest } = { ...original, docs }
  return { ...rest, planSha256: planHash(rest) }
}

beforeAll(async () => {
  if (process.env.CMS_LOCAL_BOOTSTRAP !== '1') throw new Error('These tests require isolated local data.')
  payload = await getPayload({ config, key: 'wp-import-credential-tests' })
})
afterAll(() => rmSync(directory, { recursive: true, force: true }))

test('every command that takes a plan refuses a credential and writes nothing: no documents, no run, no journal', async () => {
  const plan = file('plan.json', withTitle(`The wifi password is ${fake}`))
  const before = await counts()
  for (const command of ['dry-run', 'apply', 'publish', 'finish-media', 'attach-media']) {
    const result = run([command, '--plan', plan, ...(command === 'attach-media' ? ['--media', directory] : [])])
    expect(result.code).toBe(1)
    expect(result.out).toBe('')
    expect(result.err).toContain('credential in a sentence')
    expect(result.err).not.toContain(fake)
  }
  expect(await counts()).toEqual(before)
}, 60_000)

test('a credential in the menus settings file is refused the same way', async () => {
  const settings = read('wp-site-settings.synthetic.json')
  settings.planSha256 = original.planSha256
  settings.menus[0].name = ['gh', 'p_'].join('') + 'a1B2'.repeat(9)
  const before = await counts()
  const result = run(['menus', '--plan', file('menus-plan.json', original), '--settings', file('settings.json', settings)])
  expect(result.code).toBe(1)
  expect(result.err).toContain('menus[0].name: known token format')
  expect(result.err).not.toContain('a1B2')
  expect(await counts()).toEqual(before)
}, 30_000)

test('the refusal comes before the database is opened; an unreadable plan is refused too; accepting the ID gets past the scan', () => {
  const plan = file('unreachable.json', withTitle(`The wifi password is ${fake}`))
  const env = { ...process.env, DATABASE_URI: 'postgresql:///no_such_database?host=/nonexistent' } as Record<string, string>
  const refused = run(['apply', '--plan', plan], env)
  expect(refused.err).toStartWith('Refused: 1 suspected credential')
  const id = /\[([0-9a-f]{16})\]/.exec(refused.err)![1]
  const accepted = run(['dry-run', '--plan', plan, '--accept-findings', id], env)
  expect(accepted.code).toBe(1)
  expect(accepted.err).toStartWith('WordPress import failed.')
  writeFileSync(join(directory, 'broken.json'), '{"docs":', { mode: 0o600 })
  const broken = run(['apply', '--plan', join(directory, 'broken.json')], env)
  expect(broken.code).toBe(1)
  expect(broken.err).toStartWith('WordPress import failed.')
}, 60_000)
