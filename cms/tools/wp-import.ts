// WordPress import applier CLI. Run through the local profile so DATABASE_URI/PAYLOAD_SECRET
// are set:  direnv exec cms tools/with-local bun tools/wp-import.ts <command> ...
//   dry-run  --plan PLAN [--report OUT.json]                 read-only: what apply would create/update/skip
//   apply    --plan PLAN [--report OUT.json] [--publish] [--run-id ID] [--overwrite-edited] [--confirm-production]
//   menus    --plan PLAN --settings FILE [--report OUT.json] [--dry-run]   site menus as drafts
//   rollback --run ID    [--report OUT.json] [--discard-edits] [--confirm-production]
// PLAN comes from `bun web/tools/wp-import/import.ts plan`. Reports are exclusive 0600 files outside Git.
// The release bundle runs this same file, built for Node, as `bin/wp-import` (tools/release/README.md, "Operator tools").
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { getPayload } from 'payload'
import { cmsRuntimeOrigin } from '../src/runtime-policy'
import { CredentialRefused, parseAccepted, refuseCredentials, scanImport } from '../../web/tools/wp-import/credential-scan'
import { validatePlan } from '../../web/tools/wp-import/plan-schema'
import { OutputRefused, writePrivateJson } from '../../web/tools/private-output'
import { isLocalDatabase, productionTarget } from './local-database'
import { apply, dryRun, publishExisting, rollback } from './wp-import/apply'
import { attachMedia } from './wp-import/media'
import { finishMedia } from './wp-import/finish'
import { importMenus } from './wp-import/menus'

const usage = 'Usage: wp-import.ts dry-run|apply --plan PLAN [--report OUT] [--publish] [--run-id ID] [--overwrite-edited] | attach-media --plan PLAN --media DIR [--report OUT] [--run-id ID] [--dry-run] | finish-media --plan PLAN [--report OUT] [--run-id ID] [--dry-run] | menus --plan PLAN --settings FILE [--report OUT] [--run-id ID] [--dry-run] | publish --plan PLAN [--report OUT] [--run-id ID] [--dry-run] | rollback --run ID [--report OUT] [--discard-edits] [--allow-missing-files] [--take-over-stale [--stale-after-minutes N]] [--allow-nonlocal-database] [--confirm-production]; every command with --plan also takes --accept-findings ID,ID'
const valueFlags = new Set(['--plan', '--settings', '--media', '--report', '--run-id', '--run', '--stale-after-minutes', '--accept-findings'])
const boolFlags = new Set(['--publish', '--overwrite-edited', '--dry-run', '--discard-edits', '--allow-missing-files', '--take-over-stale', '--allow-nonlocal-database', '--confirm-production'])
/** apply, rollback, and publish, attach-media or finish-media without --dry-run change the database; dry runs do not. */
export const writes = (command: string, flags: Set<string>) => command === 'apply' || command === 'rollback' || (['publish', 'attach-media', 'finish-media', 'menus'].includes(command) && !flags.has('--dry-run'))

export { isLocalDatabase }

export function parseArgs(argv: string[]) {
  const [command, ...rest] = argv
  if (!['dry-run', 'apply', 'attach-media', 'finish-media', 'menus', 'publish', 'rollback'].includes(command)) throw new Error(usage)
  const values: Record<string, string> = {}, flags = new Set<string>()
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i]
    if (boolFlags.has(flag)) flags.add(flag)
    else if (valueFlags.has(flag) && rest[i + 1] && !rest[i + 1].startsWith('--') && !(flag in values)) values[flag] = rest[++i]
    else throw new Error(usage)
  }
  if (command === 'attach-media' ? !values['--media'] || flags.has('--publish') || flags.has('--overwrite-edited') : values['--media'] !== undefined) throw new Error(usage)
  if ((flags.has('--dry-run') && !['publish', 'attach-media', 'finish-media', 'menus'].includes(command)) || (flags.has('--allow-missing-files') && command !== 'rollback') || (['publish', 'finish-media', 'menus'].includes(command) && (flags.has('--publish') || flags.has('--overwrite-edited')))) throw new Error(usage)
  if (values['--stale-after-minutes'] !== undefined && (command !== 'rollback' || !flags.has('--take-over-stale') || !/^[1-9]\d{0,6}$/.test(values['--stale-after-minutes']))) throw new Error(usage)
  if (command === 'rollback' ? !values['--run'] || values['--plan'] : !values['--plan'] || values['--run']) throw new Error(usage)
  if (!parseAccepted(values['--accept-findings']) || (command === 'rollback' && values['--accept-findings'] !== undefined)) throw new Error(usage)
  if (command === 'menus' ? !values['--settings'] : values['--settings'] !== undefined) throw new Error(usage)
  if (flags.has('--confirm-production') && !writes(command, flags)) throw new Error(usage)
  return { command, values, flags }
}

export const confirmProductionRefusal = 'The database is a production target (a public deployment, or a database that is not local). Pass --confirm-production only for an approved, backed-up production run.'
/**
 * The local-database guard cannot tell a rehearsal from production on a host whose production PostgreSQL is itself a local socket. So the
 * importer decides "production" exactly as the roster tool does (`productionTarget`: CMS_PUBLIC_DEPLOYMENT=1, which the host's CMS environment
 * always sets, or a database that is not local), and every command that writes to a production target needs --confirm-production; in a public
 * deployment it also needs the valid production configuration. Read-only commands need neither. One difference from the roster tool stays: a
 * non-local database without the public profile is an approved target named by --allow-nonlocal-database (checked before this), not a refusal.
 */
export function productionGuard(env: Record<string, string | undefined>, command: string, flags: Set<string>) {
  if (!writes(command, flags)) return
  const { production, publicDeployment } = productionTarget(env)
  if (!production) return
  if (publicDeployment) try { cmsRuntimeOrigin(env as NodeJS.ProcessEnv) } catch { throw new Error('The database is a production target but the production configuration is invalid.') }
  if (!flags.has('--confirm-production')) throw new Error(confirmProductionRefusal)
}

/**
 * The one line printed for a failure. Fixed text only: errors can carry plan content or connection strings. A refusal about who may read the plan,
 * or about where a report may be written, says exactly what is required (without quoting any path or value); everything else stays generic.
 */
export function failureLine(error: unknown): string {
  if (error instanceof OutputRefused) return error.message // fixed text, never a path
  if (error instanceof CredentialRefused) return error.message // places, rule names and finding IDs, never the text
  const message = error instanceof Error ? error.message : ''
  if (message === 'plan-file-permissions') return 'The plan file must be owned by you and readable only by its owner (mode 0600). Copy it into an owner-only directory outside every Git checkout, run chmod 600 on the copy, and use that path.'
  if (message === 'plan-file-unsafe') return 'The plan file must be a regular file (not a link or directory) of reasonable size.'
  if (message === 'plan-file-relative') return 'Give the plan file as an absolute path.'
  return message.startsWith('Usage') || message.startsWith('The database') || message.startsWith('Run id') || message.startsWith('Invalid import plan') ? message : 'WordPress import failed. Nothing further was attempted; inspect the run ledger before retrying.'
}

/**
 * Reads what a command would import and refuses a suspected credential in it. It runs before the database is opened, so a refusal writes
 * nothing. A file that is unreadable, is not a valid plan or makes the scan fail also stops the command here.
 */
export function readImport(command: string, values: Record<string, string>): { plan: unknown; settings: unknown } {
  const plan = readPlan(values['--plan'])
  const settings = command === 'menus' ? readPlan(values['--settings']) : undefined
  const menus = settings === undefined ? undefined : (settings as { menus?: unknown }).menus
  refuseCredentials(scanImport(validatePlan(plan), menus), parseAccepted(values['--accept-findings'])!)
  return { plan, settings }
}

export function readPlan(path: string): unknown {
  // Absolute only, like every report path: the packaged command runs from the release directory, so a relative path would mean something else there.
  if (!isAbsolute(path)) throw new Error('plan-file-relative')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > 128 * 1024 * 1024) throw new Error('plan-file-unsafe')
    if (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) throw new Error('plan-file-permissions')
    const buffer = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < stat.size) { const n = readSync(fd, buffer, offset, stat.size - offset, offset); if (n === 0) break; offset += n }
    return JSON.parse(buffer.toString('utf8'))
  } finally { closeSync(fd) }
}

/** The command line. The release bundle's `bin/wp-import` runs this same function (`tools/release-wp-import.ts`). */
export async function main(argv: string[] = process.argv.slice(2)): Promise<never> {
  let exit = 0
  let payload: Awaited<ReturnType<typeof getPayload>> | undefined
  try {
    const { command, values, flags } = parseArgs(argv)
    if (!isLocalDatabase(process.env.DATABASE_URI) && !flags.has('--allow-nonlocal-database')) throw new Error('The database is not local. Pass --allow-nonlocal-database only for an approved target.')
    productionGuard(process.env, command, flags)
    const { plan, settings } = command === 'rollback' ? { plan: undefined, settings: undefined } : readImport(command, values)
    const { default: config } = await import('../src/payload.config')
    payload = await getPayload({ config })
    let report: unknown, summary: Record<string, unknown>
    if (command === 'rollback') {
      const result = await rollback(payload, values['--run'], { discardEdits: flags.has('--discard-edits'), allowMissingFiles: flags.has('--allow-missing-files'), takeOverStale: flags.has('--take-over-stale'), ...(values['--stale-after-minutes'] ? { staleAfterMs: Number(values['--stale-after-minutes']) * 60_000 } : {}) })
      report = result; summary = { ...result }
      if (!result.ok) exit = 1
    } else if (command === 'attach-media') {
      const run = await attachMedia(payload, plan, values['--media'], { write: !flags.has('--dry-run'), runId: values['--run-id'] })
      report = run; summary = { mode: run.mode, runId: run.runId, counts: run.counts }
      if (run.counts.failed) exit = 1
    } else if (command === 'finish-media') {
      const run = await finishMedia(payload, plan, { write: !flags.has('--dry-run'), runId: values['--run-id'] })
      report = run; summary = { mode: run.mode, runId: run.runId, counts: run.counts }
      if (run.counts.failed) exit = 1
    } else if (command === 'menus') {
      const run = await importMenus(payload, plan, settings, { write: !flags.has('--dry-run'), runId: values['--run-id'] })
      report = run; summary = { mode: run.mode, runId: run.runId, counts: run.counts }
      if (run.counts.failed) exit = 1
    } else if (command === 'publish') {
      const run = await publishExisting(payload, plan, { write: !flags.has('--dry-run'), runId: values['--run-id'] })
      report = run; summary = { mode: run.mode, runId: run.runId, counts: run.counts }
      if (run.counts.failed) exit = 1
    } else {
      const run = command === 'apply'
        ? await apply(payload, plan, { publish: flags.has('--publish'), runId: values['--run-id'], overwriteEdited: flags.has('--overwrite-edited') })
        : await dryRun(payload, plan, { publish: flags.has('--publish'), overwriteEdited: flags.has('--overwrite-edited') })
      report = run
      summary = { mode: run.mode, runId: run.runId, counts: { created: run.counts.created, updated: run.counts.updated, skipped: run.counts.skipped, failed: run.counts.failed, redirects: run.counts.redirects, byCollection: run.counts.byCollection } }
      if (run.counts.failed || run.counts.redirects.failed) exit = 1
    }
    if (values['--report']) writePrivateJson(values['--report'], JSON.stringify(report, null, 2) + '\n')
    console.log(JSON.stringify({ ...summary, reportWritten: Boolean(values['--report']) }, null, 2))
  } catch (error) {
    // Fixed text only: errors can carry plan content or connection strings.
    console.error(failureLine(error))
    exit = 1
  } finally { await payload?.db.destroy?.() }
  process.exit(exit)
}

if (import.meta.main) await main()
