// A synthetic Kinsta-shaped ZIP, taken through the same steps a real export will be:
// preflight + extraction, apply, attach the originals, repeat, and roll back.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getPayload } from 'payload'
import config from '../src/payload.config'
import { mediaDirectory } from '../src/media-directory'
import { apply, rollback } from '../tools/wp-import/apply'
import { attachMedia } from '../tools/wp-import/media'
import { parseArgs, writes } from '../tools/wp-import'
import type { Plan } from '../../web/tools/wp-import/plan-schema'

const plan: Plan = JSON.parse(readFileSync(new URL('./fixtures/wp-import-plan.synthetic.json', import.meta.url), 'utf8'))
const stamp = crypto.randomUUID().slice(0, 6)
let counter = 0
const runId = () => `wpimport-media-${stamp}-${++counter}`
const directory = realpathSync(mkdtempSync(join(tmpdir(), 'terrace-wp-media-')))
const zip = join(directory, 'kinsta.zip'), planFile = join(directory, 'plan.json'), media = join(directory, 'media')
let payload: Awaited<ReturnType<typeof getPayload>>

// Builds the archive with Python's zipfile (the extractor's own language; no extra dependency).
const builder = `
import base64, sys, zipfile
png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
jpg = base64.b64decode("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=")
with zipfile.ZipFile(sys.argv[1], "w") as z:
    z.writestr("site.sql", "INSERT INTO wp_gf_entry VALUES ('synthetic-gravity-entry');")
    z.writestr("public/wp-load.php", "<?php /* never executed */")
    z.writestr("public/wp-content/uploads/gravity_forms/1/submission.png", png)
    z.writestr("public/wp-content/uploads/2024/03/fall-cover.jpg", jpg)
    z.writestr("public/wp-content/uploads/2024/03/story-photo.png", png)
    pdf, offsets = b"%PDF-1.4\\n", []
    for number, body in enumerate([b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [] /Count 0 >>"], 1):
        offsets.append(len(pdf))
        pdf += b"%d 0 obj\\n%s\\nendobj\\n" % (number, body)
    table = len(pdf)
    pdf += b"xref\\n0 3\\n0000000000 65535 f \\n" + b"".join(b"%010d 00000 n \\n" % at for at in offsets)
    pdf += b"trailer\\n<< /Size 3 /Root 1 0 R >>\\nstartxref\\n%d\\n%%%%EOF\\n" % table
    z.writestr("public/wp-content/uploads/2024/03/fall-2024.pdf", pdf)
`
const python = (...args: string[]) => {
  const result = Bun.spawnSync(['python3', '-B', ...args], { stdout: 'pipe', stderr: 'pipe' })
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
  return result.stdout.toString()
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
  python('-c', builder, zip)
  chmodSync(zip, 0o600)
  writeFileSync(planFile, JSON.stringify(plan), { mode: 0o600 })
  python(join(import.meta.dir, '../../web/tools/kinsta-media-extract.py'), zip, planFile, media)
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

    const result = await rollback(payload, attached)
    expect(result).toMatchObject({ ok: true, restored: 3 })
    expect((await records()).every(record => !record.filename)).toBe(true)
    for (const name of names) expect(existsSync(join(mediaDirectory(), name))).toBe(false)
    expect((await rollback(payload, applied)).ok).toBe(true)
    expect(await records()).toEqual([])
  })
})
