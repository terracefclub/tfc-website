// A synthetic Kinsta-shaped ZIP, taken through the same steps a real export will be:
// preflight + extraction, apply, attach the originals, repeat, and roll back.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getPayload } from 'payload'
import config from '../src/payload.config'
import { mediaDirectory } from '../src/media-directory'
import { apply, rollback } from '../tools/wp-import/apply'
import { attachMedia } from '../tools/wp-import/media'
import { finishMedia } from '../tools/wp-import/finish'
import { hashOf } from '../../web/tools/wp-import/plan-schema'
import { parseArgs, writes } from '../tools/wp-import'
import type { Plan } from '../../web/tools/wp-import/plan-schema'

const plan: Plan = JSON.parse(readFileSync(new URL('./fixtures/wp-import-plan.synthetic.json', import.meta.url), 'utf8'))
const stamp = crypto.randomUUID().slice(0, 6)
let counter = 0
const runId = () => `wpimport-media-${stamp}-${++counter}`
const directory = realpathSync(mkdtempSync(join(tmpdir(), 'terrace-wp-media-')))
const zip = join(directory, 'kinsta.zip'), planFile = join(directory, 'plan.json'), media = join(directory, 'media')
let payload: Awaited<ReturnType<typeof getPayload>>

// Synthetic originals, keyed by their path under wp-content/uploads.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const jpg = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64')
function minimalPdf() {
  let pdf = '%PDF-1.4\n'
  const offsets = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [] /Count 0 >>'].map((body, index) => {
    const at = pdf.length
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`
    return at
  })
  const table = pdf.length
  pdf += `xref\n0 3\n0000000000 65535 f \n${offsets.map(at => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}`
  return Buffer.from(`${pdf}trailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`)
}
const originals: Record<string, Buffer> = { '2024/03/fall-cover.jpg': jpg, '2024/03/story-photo.png': png, '2024/03/fall-2024.pdf': minimalPdf() }

// With Python present, the originals go into a Kinsta-shaped ZIP and through the real preflight and
// extractor. The CI container has no Python; there the same extractor output is written directly
// (the extractor itself is tested in web/tests/test_kinsta_backup_preflight.py).
const builder = `
import base64, json, sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w") as z:
    z.writestr("site.sql", "INSERT INTO wp_gf_entry VALUES ('synthetic-gravity-entry');")
    z.writestr("public/wp-load.php", "<?php /* never executed */")
    z.writestr("public/wp-content/uploads/gravity_forms/1/submission.png", b"synthetic")
    for name, content in json.loads(sys.argv[2]).items():
        z.writestr("public/wp-content/uploads/" + name, base64.b64decode(content))
`
const python = (...args: string[]) => {
  const result = Bun.spawnSync(['python3', '-B', ...args], { stdout: 'pipe', stderr: 'pipe' })
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
}

function prepareMedia() {
  writeFileSync(planFile, JSON.stringify(plan), { mode: 0o600 })
  if (Bun.which('python3')) {
    python('-c', builder, zip, JSON.stringify(Object.fromEntries(Object.entries(originals).map(([name, content]) => [name, content.toString('base64')]))))
    chmodSync(zip, 0o600)
    python(join(import.meta.dir, '../../web/tools/kinsta-media-extract.py'), zip, planFile, media)
    return
  }
  mkdirSync(media, { mode: 0o700 })
  const files: Record<string, unknown>[] = [], skipped: Record<string, unknown>[] = []
  for (const doc of plan.docs.filter(doc => doc.collection === 'media')) {
    const { sourceFile, mimeType } = doc.data as { sourceFile?: string; mimeType?: string }
    const content = originals[sourceFile ?? '']
    if (!content) { skipped.push({ wpId: doc.wpId, reason: 'not-in-archive' }); continue }
    const name = sourceFile!.split('/').at(-1)!, file = `${doc.wpId}.${name.split('.').at(-1)}`
    writeFileSync(join(media, file), content, { mode: 0o600 })
    files.push({ wpId: doc.wpId, file, name, mimeType, bytes: content.length, sha256: createHash('sha256').update(content).digest('hex') })
  }
  writeFileSync(join(media, 'manifest.json'), JSON.stringify({ schemaVersion: 1, kind: 'wp-import-media-manifest', planSha256: plan.planSha256, files, skipped }), { mode: 0o600 })
}

async function purge() {
  for (const collection of ['redirects', 'events', 'newsletters', 'posts', 'pages', 'initiatives', 'media'] as const) {
    await payload.delete({ collection, where: { wpId: { exists: true } }, overrideAccess: true })
  }
  await payload.delete({ collection: 'wp-import-journal', where: { runId: { like: 'wpimport-media-' } }, overrideAccess: true })
  await payload.delete({ collection: 'wp-import-runs', where: { runId: { like: 'wpimport-media-' } }, overrideAccess: true })
}
const records = async () => (await payload.find({ collection: 'media', where: { wpId: { exists: true } }, sort: 'wpId', pagination: false, depth: 0, overrideAccess: true })).docs as any[]
const attachedIds = [3001, 3002, 3003]

beforeAll(async () => {
  if (process.env.CMS_LOCAL_BOOTSTRAP !== '1') throw new Error('Integration tests require the isolated local profile.')
  payload = await getPayload({ config, key: 'wp-import-media-tests' })
  await purge()
  prepareMedia()
})
afterAll(async () => {
  await purge()
  await payload.db.destroy?.()
  rmSync(directory, { recursive: true, force: true })
})

describe('Kinsta ZIP media', () => {
  const applied = runId(), attached = runId()

  test('command line: attach-media needs a media directory and writes unless it is a dry run', () => {
    expect(() => parseArgs(['attach-media', '--plan', '/p.json'])).toThrow('Usage')
    expect(() => parseArgs(['apply', '--plan', '/p.json', '--media', '/m'])).toThrow('Usage')
    const parsed = parseArgs(['attach-media', '--plan', '/p.json', '--media', '/m', '--dry-run'])
    expect(writes(parsed.command, parsed.flags)).toBe(false)
    expect(writes('attach-media', new Set())).toBe(true)
  })

  test('before apply nothing is attached', async () => {
    const report = await attachMedia(payload, plan, media, { write: false })
    expect(report.counts.attached).toBe(0)
    expect(report.documents.every(item => item.reason === 'not-imported')).toBe(true)
  })

  test('a dry run writes nothing, then the originals are attached and stay private', async () => {
    expect((await apply(payload, plan, { runId: applied })).counts.failed).toBe(0)
    const preview = await attachMedia(payload, plan, media, { write: false })
    expect(preview.counts.attached).toBe(attachedIds.length)
    expect((await records()).every(record => !record.filename)).toBe(true)

    const report = await attachMedia(payload, plan, media, { runId: attached })
    expect(report.counts).toEqual({ files: 3, attached: 3, skipped: 0, failed: 0, notInArchive: 3 })
    const after = await records()
    expect(after.filter(record => record.filename).map(record => record.wpId)).toEqual(attachedIds)
    for (const record of after) expect(record.public).toBe(false)
    for (const record of after.filter(record => record.filename)) expect(existsSync(join(mediaDirectory(), record.filename))).toBe(true)
  })

  test('repeating the attach and the apply changes nothing', async () => {
    const again = await attachMedia(payload, plan, media, { runId: runId() })
    expect(again.counts.attached).toBe(0)
    expect(again.documents.every(item => item.reason === 'already-attached')).toBe(true)
    const reapplied = await apply(payload, plan, { runId: runId() })
    expect(reapplied.counts.created + reapplied.counts.updated + reapplied.counts.failed).toBe(0)
  })

  test('a changed file or another plan is refused', async () => {
    const file = join(media, '3003.png'), original = readFileSync(file)
    writeFileSync(file, Buffer.concat([original, Buffer.from('x')]))
    const report = await attachMedia(payload, plan, media, { write: false })
    expect(report.documents.find(item => item.wpId === 3003)).toEqual({ wpId: 3003, action: 'failed', reason: 'media-file-changed' })
    writeFileSync(file, original)
    const manifest = join(media, 'manifest.json'), saved = readFileSync(manifest, 'utf8')
    writeFileSync(manifest, saved.replace(plan.planSha256, '0'.repeat(64)))
    await expect(attachMedia(payload, plan, media, { write: false })).rejects.toThrow('media-manifest-for-another-plan')
    writeFileSync(manifest, saved)
  })

  // The committed plan has no body link to an attachment, so one is added and the plan resealed.
  const linked = (() => {
    const copy: Plan = structuredClone(plan)
    const doc = copy.docs.find(item => item.collection === 'posts' && item.data.bodyHtml)!
    const old = 'https://princetonterraceclub.org/wp-content/uploads/2024/03'
    doc.data.bodyHtml += `<p><a href="${old}/fall-2024.pdf" rel="noopener noreferrer">Issue</a></p><img src="${old}/story-photo-300x200.png" alt="Synthetic"><img src="${old}/absent.jpg" alt="Not held">`
    doc.targetHash = hashOf({ data: doc.data, refs: doc.refs })
    const { planSha256, ...rest } = copy
    return { plan: { ...rest, planSha256: hashOf(rest) } as Plan, wpId: doc.wpId }
  })()
  const body = async () => (await payload.find({ collection: 'posts', where: { wpId: { equals: linked.wpId } }, draft: true, depth: 0, overrideAccess: true })).docs[0] as any
  const flagged = async () => {
    let total = 0
    for (const collection of ['events', 'newsletters', 'initiatives'] as const) {
      const found = await payload.find({ collection, where: { wpId: { exists: true } }, draft: true, depth: 0, pagination: false, overrideAccess: true })
      total += found.docs.filter((doc: any) => doc.wpReviewFlags?.includes('media-bytes-pending')).length
    }
    return total
  }

  test('finish-media rewrites upload links to attached files, clears the pending flag, and rolls back', async () => {
    const edit = runId()
    expect((await apply(payload, linked.plan, { runId: edit })).counts.failed).toBe(0)
    const original = (await body()).bodyHtml, pendingBefore = await flagged()
    const preview = await finishMedia(payload, linked.plan, { write: false })
    expect((await body()).bodyHtml).toBe(original)

    const finish = runId()
    const report = await finishMedia(payload, linked.plan, { runId: finish })
    expect(report.counts).toEqual(preview.counts)
    expect(report.counts.failed).toBe(0)
    expect(report.counts.linksRewritten).toBe(1)
    expect(report.counts.flagsCleared).toBeGreaterThan(0)
    expect(await flagged()).toBe(pendingBefore - report.counts.flagsCleared)
    const after = (await body()).bodyHtml as string
    expect(after.match(/\/api\/media\/file\//g)).toHaveLength(2)
    expect(after).toContain('/wp-content/uploads/2024/03/absent.jpg')
    expect((await finishMedia(payload, linked.plan, { runId: runId() })).counts.updated).toBe(0)
    expect((await rollback(payload, attached)).refusals.map(item => item.reason)).toContain('later-run-depends-on-document')

    expect((await rollback(payload, finish)).ok).toBe(true)
    expect((await body()).bodyHtml).toBe(original)
    expect(await flagged()).toBe(pendingBefore)
    expect((await rollback(payload, edit)).ok).toBe(true)
  })

  test('rollback removes the files first, then the references', async () => {
    const names = (await records()).filter(record => record.filename).map(record => record.filename)
    const early = await rollback(payload, applied)
    expect(early.ok).toBe(false)
    expect(early.refusals.map(item => item.reason)).toContain('later-run-depends-on-document')

    const [first] = (await records()).filter(record => record.filename)
    const flag = (data: Record<string, unknown>) => payload.db.updateOne({ collection: 'media', id: first.id, data } as any)
    await flag({ public: true })
    expect((await rollback(payload, attached, { discardEdits: true })).refusals.map(item => item.reason)).toContain('media-made-public')
    await flag({ public: false, filesize: first.filesize + 1 })
    expect((await rollback(payload, attached)).refusals.map(item => item.reason)).toContain('edited-since-import')
    await flag({ filesize: first.filesize })

    // A genuinely lost file blocks the rollback until the operator says so.
    rmSync(join(mediaDirectory(), names[0]))
    expect((await rollback(payload, attached)).refusals.map(item => item.reason)).toContain('media-file-not-found')
    const result = await rollback(payload, attached, { allowMissingFiles: true })
    expect(result).toMatchObject({ ok: true, restored: 3 })
    expect((await records()).every(record => !record.filename)).toBe(true)
    for (const name of names) expect(existsSync(join(mediaDirectory(), name))).toBe(false)
    expect((await rollback(payload, applied)).ok).toBe(true)
    expect(await records()).toEqual([])
  })
})
