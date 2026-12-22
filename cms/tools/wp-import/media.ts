// Give imported reference-only Media records their original bytes. The files come from
// web/tools/kinsta-media-extract.py (a private directory with manifest.json). Records stay
// private; an editor decides what becomes public. The run is journaled, so
// `rollback --run ID` turns the records back into references and removes the files.
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'
import { validatePlan } from '../../../web/tools/wp-import/plan-schema'
import { appliedHash, byWpId, claimRun, executor, inTransaction, latestOf, newRunId, reasonOf } from './apply'

export type AttachOutcome = { wpId: number; action: 'attached' | 'skipped' | 'failed'; reason?: string }
export type AttachReport = {
  schemaVersion: 1; kind: 'wp-import-media-report'; mode: 'dry-run' | 'attach'; runId: string | null; planSha256: string
  counts: { files: number; attached: number; skipped: number; failed: number; notInArchive: number }; documents: AttachOutcome[]; writes: boolean
}
type Entry = { wpId: number; file: string; name: string; mimeType: string; bytes: number; sha256: string }

function readOwnFile(path: string): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > 64 * 1024 * 1024 || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) throw new Error('media-file-permissions')
    return readFileSync(fd)
  } finally { closeSync(fd) }
}

function readManifest(directory: string, planSha256: string): { files: Entry[]; skipped: unknown[] } {
  if (!isAbsolute(directory)) throw new Error('media-directory-relative')
  const manifest = JSON.parse(readOwnFile(join(directory, 'manifest.json')).toString('utf8'))
  if (manifest?.kind !== 'wp-import-media-manifest' || manifest.schemaVersion !== 1 || !Array.isArray(manifest.files) || !Array.isArray(manifest.skipped)) throw new Error('media-manifest-invalid')
  if (manifest.planSha256 !== planSha256) throw new Error('media-manifest-for-another-plan')
  for (const entry of manifest.files as Entry[]) {
    if (!Number.isSafeInteger(entry.wpId) || !/^\d+\.(jpg|png|webp|pdf)$/.test(entry.file) || !/^[A-Za-z0-9_][A-Za-z0-9._-]{0,119}$/.test(entry.name)) throw new Error('media-manifest-invalid')
  }
  return manifest
}

export async function attachMedia(payload: Payload, input: unknown, directory: string, options: { write?: boolean; runId?: string; now?: () => Date } = {}): Promise<AttachReport> {
  const plan = validatePlan(input)
  const manifest = readManifest(directory, plan.planSha256)
  const planned = new Set(plan.docs.filter(doc => doc.collection === 'media').map(doc => doc.wpId))
  const write = options.write !== false
  const now = options.now ?? (() => new Date())
  const runId = write ? options.runId ?? newRunId(now()) : null
  if (runId) {
    if (!/^[a-z0-9][a-z0-9-]{7,63}$/.test(runId)) throw new Error('Invalid run id.')
    if ((await payload.find({ collection: 'wp-import-runs', where: { runId: { equals: runId } }, limit: 1, overrideAccess: true })).totalDocs) throw new Error('Run id already used.')
    await payload.create({ collection: 'wp-import-runs', overrideAccess: true, data: { runId, status: 'running', publish: false, startedAt: now().toISOString(), sourceSha256: plan.sourceSha256, planSha256: plan.planSha256 } })
  }
  const documents: AttachOutcome[] = []
  let sequence = 0, completed = false
  try {
    for (const entry of manifest.files) {
      const outcome: AttachOutcome = { wpId: entry.wpId, action: 'skipped' }
      try {
        const data = readOwnFile(join(directory, entry.file))
        if (data.length !== entry.bytes || createHash('sha256').update(data).digest('hex') !== entry.sha256) throw new Error('media-file-changed')
        const existing = planned.has(entry.wpId) ? await byWpId(payload, 'media', entry.wpId) : undefined
        if (!existing) outcome.reason = 'not-imported'
        else if (existing.filename) outcome.reason = 'already-attached'
        else if (existing.wpAppliedHash !== appliedHash('media', existing)) outcome.reason = 'locally-edited'
        else if (!write) outcome.action = 'attached'
        else {
          const before = Object.fromEntries(['mimeType', 'width', 'height'].map(key => [key, existing[key] ?? null]))
          await inTransaction(payload, async req => {
            await claimRun(payload, req, runId!)
            await payload.update({ collection: 'media', id: existing.id, data: {}, file: { data, mimetype: entry.mimeType, name: entry.name, size: data.length }, overrideAccess: true, req, depth: 0 })
            const stored = (await latestOf(payload, 'media', existing.id, req))!
            const hash = appliedHash('media', stored)
            await payload.db.updateOne({ collection: 'media', id: existing.id, data: { wpAppliedHash: hash, wpImportRun: runId }, req, returning: false } as any)
            await payload.create({
              collection: 'wp-import-journal', overrideAccess: true, req,
              data: { runId: runId!, sequence: ++sequence, collection: 'media', docId: String(existing.id), wpId: entry.wpId, action: 'updated', postHash: hash,
                preImage: { attach: true, attached: { filename: stored.filename, filesize: stored.filesize }, data: before, wpAppliedHash: existing.wpAppliedHash ?? null, wpImportRun: existing.wpImportRun ?? null } },
            })
          }).catch(error => { sequence--; throw error })
          outcome.action = 'attached'
        }
      } catch (error) { outcome.action = 'failed'; outcome.reason = reasonOf(error) }
      documents.push(outcome)
      if (outcome.reason === 'run-no-longer-running') throw new Error('run-no-longer-running')
    }
    completed = true
  } finally {
    if (runId) {
      const failed = !completed || documents.some(item => item.action === 'failed')
      const counts = { attached: documents.filter(item => item.action === 'attached').length }
      await executor(payload).execute(sql`UPDATE wp_import_runs SET status = ${failed ? 'failed' : 'completed'}, finished_at = ${now().toISOString()}, counts = ${JSON.stringify(counts)}::jsonb, updated_at = now() WHERE run_id = ${runId} AND status = 'running'`)
    }
  }
  const count = (action: AttachOutcome['action']) => documents.filter(item => item.action === action).length
  return {
    schemaVersion: 1, kind: 'wp-import-media-report', mode: write ? 'attach' : 'dry-run', runId, planSha256: plan.planSha256,
    counts: { files: manifest.files.length, attached: count('attached'), skipped: count('skipped'), failed: count('failed'), notInArchive: manifest.skipped.length },
    documents, writes: write,
  }
}
