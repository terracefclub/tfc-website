// Step after `attach-media`: point old-site upload links in imported bodies at the attached originals, and clear
// `media-bytes-pending` where every referenced file is now present. Publication and media visibility are not changed:
// attached files stay private until an editor approves them. Journaled like an update, so `rollback` restores it.
import type { Payload } from 'payload'
import { rewriteUploadLinks } from '../../../web/tools/wp-import/links'
import { validatePlan, type PlanCollection } from '../../../web/tools/wp-import/plan-schema'
import { oldSiteHosts } from '../../../web/src/lib/site-routes'
import { appliedHash, byWpId, claimRun, executor, inTransaction, latestOf, managedKeys, newRunId, normalizeValue, reasonOf, runIdPattern, stampVersionHash, type Doc } from './apply'
import { sql } from '@payloadcms/db-postgres'

export type FinishOutcome = { ordinal: number; collection: PlanCollection; action: 'updated' | 'skipped' | 'failed'; reason?: string; linksRewritten?: boolean; flagCleared?: boolean }
export type FinishReport = {
  schemaVersion: 1; kind: 'wp-import-finish-report'; mode: 'dry-run' | 'finish'; runId: string | null; planSha256: string
  counts: { updated: number; linksRewritten: number; flagsCleared: number; skipped: number; failed: number }; documents: FinishOutcome[]; writes: boolean
}
const pending = 'media-bytes-pending'

export async function finishMedia(payload: Payload, input: unknown, options: { write?: boolean; runId?: string; now?: () => Date } = {}): Promise<FinishReport> {
  const plan = validatePlan(input)
  const write = options.write !== false
  const now = options.now ?? (() => new Date())
  const runId = write ? options.runId ?? newRunId(now()) : null
  // Attached originals, by WordPress ID and by their old path below wp-content/uploads.
  const files = new Map<number, string>(), byPath = new Map<string, string>(), hosts = new Set<string>(oldSiteHosts)
  for (const doc of plan.docs.filter(doc => doc.collection === 'media')) {
    const { sourceUrl, sourceFile } = doc.data as { sourceUrl?: string; sourceFile?: string }
    const url = sourceUrl && URL.canParse(sourceUrl) ? new URL(sourceUrl) : undefined
    if (url) hosts.add(url.hostname)
    const filename = (await byWpId(payload, 'media', doc.wpId))?.filename as string | undefined
    if (!filename) continue
    files.set(doc.wpId, filename)
    const path = sourceFile ?? (url ? decodeURIComponent(url.pathname).split('/wp-content/uploads/')[1] : undefined)
    if (path) byPath.set(path, `/api/media/file/${encodeURIComponent(filename)}`)
  }

  // The run row is opened only after the lookups, so a failure there leaves no run behind.
  if (runId) {
    if (!runIdPattern.test(runId)) throw new Error('Invalid run id.')
    if ((await payload.find({ collection: 'wp-import-runs', where: { runId: { equals: runId } }, limit: 1, overrideAccess: true })).totalDocs) throw new Error('Run id already used.')
    await payload.create({ collection: 'wp-import-runs', overrideAccess: true, data: { runId, status: 'running', publish: false, startedAt: now().toISOString(), sourceSha256: plan.sourceSha256, planSha256: plan.planSha256 } })
  }

  const documents: FinishOutcome[] = []
  let sequence = 0, completed = false
  try {
    for (const doc of plan.docs) {
      if (doc.collection === 'media') continue
      const outcome: FinishOutcome = { ordinal: doc.ordinal, collection: doc.collection, action: 'skipped' }
      try {
        const main = await byWpId(payload, doc.collection, doc.wpId)
        const existing = main && ((await latestOf(payload, doc.collection, main.id)) ?? main)
        const keys = managedKeys(doc.collection)
        const next: Record<string, unknown> = {}
        if (existing && keys.includes('bodyHtml') && existing.bodyHtml) {
          const html = rewriteUploadLinks(String(existing.bodyHtml), hosts, path => byPath.get(path) ?? null)
          if (html !== existing.bodyHtml) next.bodyHtml = html
        }
        const flags = (existing?.wpReviewFlags ?? []) as string[]
        const refs = Object.values(doc.refs).flat() as number[]
        if (flags.includes(pending) && refs.length && refs.every(id => files.has(id))) next.wpReviewFlags = flags.filter(flag => flag !== pending)
        if (!main || !existing) outcome.reason = 'not-imported'
        else if (main.wpContentHash !== doc.targetHash) outcome.reason = 'differs-from-plan'
        else if (main.wpAppliedHash !== appliedHash(doc.collection, existing)) outcome.reason = 'locally-edited'
        else if (!Object.keys(next).length) outcome.reason = 'unchanged'
        else {
          outcome.linksRewritten = 'bodyHtml' in next
          outcome.flagCleared = 'wpReviewFlags' in next
          if (write) await update(payload, doc.collection, doc.wpId, main, existing, next, runId!, ++sequence)
          outcome.action = 'updated'
        }
      } catch (error) { outcome.action = 'failed'; outcome.reason = reasonOf(error) }
      documents.push(outcome)
      if (outcome.reason === 'run-no-longer-running') throw new Error('run-no-longer-running')
    }
    completed = true
  } finally {
    if (runId) {
      const failed = !completed || documents.some(item => item.action === 'failed')
      const counts = { updated: documents.filter(item => item.action === 'updated').length }
      await executor(payload).execute(sql`UPDATE wp_import_runs SET status = ${failed ? 'failed' : 'completed'}, finished_at = ${now().toISOString()}, counts = ${JSON.stringify(counts)}::jsonb, updated_at = now() WHERE run_id = ${runId} AND status = 'running'`)
    }
  }
  const done = documents.filter(item => item.action === 'updated')
  return {
    schemaVersion: 1, kind: 'wp-import-finish-report', mode: write ? 'finish' : 'dry-run', runId, planSha256: plan.planSha256,
    counts: { updated: done.length, linksRewritten: done.filter(item => item.linksRewritten).length, flagsCleared: done.filter(item => item.flagCleared).length, skipped: documents.filter(item => item.action === 'skipped').length, failed: documents.filter(item => item.action === 'failed').length },
    documents, writes: write,
  }
}

async function update(payload: Payload, collection: PlanCollection, wpId: number, main: Doc, existing: Doc, next: Record<string, unknown>, runId: string, sequence: number) {
  const published = main._status === 'published'
  const before = Object.fromEntries(Object.keys(next).map(key => [key, normalizeValue(existing[key]) ?? null]))
  await inTransaction(payload, async req => {
    await claimRun(payload, req, runId)
    // As in apply: publication never changes; a published document receives a draft version for an editor to review.
    await payload.update({ collection: collection as any, id: main.id, data: { ...next, ...(main._status && !published ? { _status: main._status } : {}) } as any, overrideAccess: true, req, depth: 0, ...(published ? { draft: true } : {}) })
    const hash = appliedHash(collection, (await latestOf(payload, collection, main.id, req))!)
    await payload.db.updateOne({ collection: collection as any, id: main.id, data: published ? { wpAppliedHash: hash, wpImportRun: runId } : { wpAppliedHash: hash }, req, returning: false } as any)
    await stampVersionHash(payload, req, collection, main.id, hash)
    await payload.create({
      collection: 'wp-import-journal', overrideAccess: true, req,
      data: { runId, sequence, collection, docId: String(main.id), wpId, action: 'updated', postHash: hash,
        preImage: { finish: true, data: before, postStatus: main._status ?? null, wpContentHash: main.wpContentHash ?? null, wpAppliedHash: main.wpAppliedHash ?? null, wpImportRun: main.wpImportRun ?? null } },
    })
  })
}
