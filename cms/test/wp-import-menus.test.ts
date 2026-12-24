// Navigation menus on real PostgreSQL: the collection's validation and access rules, and the import of the menus read from
// the synthetic Kinsta-shaped dump (web/tests/fixtures/wp-import/menus.sql; web/tests/test_kinsta_backup_preflight.py proves
// the committed settings file is what the tool reads from it).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { getPayload } from 'payload'
import config from '../src/payload.config'
import { apply, rollback } from '../tools/wp-import/apply'
import { importMenus } from '../tools/wp-import/menus'
import { parseArgs, writes } from '../tools/wp-import'
import type { Plan } from '../../web/tools/wp-import/plan-schema'
import { createPayloadClient } from '../../web/src/lib/server/payload'

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'))
const plan: Plan = fixture('wp-import-plan.synthetic.json')
const settings = fixture('wp-site-settings.synthetic.json')
let payload: Awaited<ReturnType<typeof getPayload>>
const stamp = crypto.randomUUID().slice(0, 6)
const runId = (name: string) => `wpimport-menus-${stamp}-${name}`
const applied = runId('apply'), imported = runId('menus')

const purgeMenus = () => payload.delete({ collection: 'menus', where: { id: { exists: true } }, overrideAccess: true })
async function purge() {
  await purgeMenus()
  for (const collection of ['redirects', 'events', 'newsletters', 'posts', 'pages', 'initiatives', 'media'] as const) {
    await payload.delete({ collection, where: { wpId: { exists: true } }, overrideAccess: true })
  }
  await payload.delete({ collection: 'wp-import-journal', where: { runId: { like: 'wpimport-menus-' } }, overrideAccess: true })
  await payload.delete({ collection: 'wp-import-runs', where: { runId: { like: 'wpimport-menus-' } }, overrideAccess: true })
}
const menus = async () => (await payload.find({ collection: 'menus', sort: 'wpId', depth: 0, draft: true, pagination: false, overrideAccess: true })).docs as any[]
const pageId = async (wpId: number) => (await payload.find({ collection: 'pages', where: { wpId: { equals: wpId } }, depth: 0, overrideAccess: true })).docs[0].id
/** Labels and targets as an indented outline, so nesting and order are asserted together. */
const outline = (items: any[] = [], depth = 0): string[] => items.flatMap(item =>
  [`${'  '.repeat(depth)}${item.label} [${item.type}${item.path ? ` ${item.path}` : ''}${item.url ? ` ${item.url}` : ''}]`, ...outline(item.children ?? item.subitems ?? [], depth + 1)])

beforeAll(async () => {
  if (process.env.CMS_LOCAL_BOOTSTRAP !== '1') throw new Error('Integration tests require the isolated local profile.')
  payload = await getPayload({ config, key: 'wp-import-menus-tests' })
  await purge()
  await apply(payload, plan, { publish: true, runId: applied })
})
afterAll(async () => {
  await purge()
  await payload.db.destroy?.()
})

describe('menus collection', () => {
  const create = (data: Record<string, unknown>) => payload.create({ collection: 'menus', data: data as never, overrideAccess: true })

  test('refuses broken links, drafts included', async () => {
    for (const item of [
      { label: 'x', type: 'url', url: 'javascript:alert(1)' }, { label: 'x', type: 'url' }, { label: 'x', type: 'page' },
      { label: 'x', type: 'path', path: '//evil.invalid/' }, { label: 'x', type: 'path', path: '/a?b=1' }, { label: '', type: 'heading' },
    ]) for (const _status of ['draft', 'published']) await expect(create({ name: 'Bad', items: [item], _status })).rejects.toThrow()
  })

  test('one menu per location, and visitors see only published menus', async () => {
    const first = await create({ name: 'Live', location: 'header', _status: 'published', items: [{ label: 'Events', type: 'path', path: '/events/', children: [{ label: 'Shows', type: 'path', path: '/shows-archive/', subitems: [{ label: 'Away', type: 'url', url: 'https://example.invalid/' }] }] }] })
    await expect(create({ name: 'Second', location: 'header', _status: 'draft' })).rejects.toThrow()
    await create({ name: 'Unpublished', location: 'footer-primary', _status: 'draft' })
    const visible = await payload.find({ collection: 'menus', overrideAccess: false, depth: 0 })
    expect(visible.docs.map(doc => doc.id)).toEqual([first.id])
    await expect(payload.create({ collection: 'menus', data: { name: 'Anonymous' } as never, overrideAccess: false })).rejects.toThrow()
    await payload.delete({ collection: 'menus', where: { id: { exists: true } }, overrideAccess: true })
  })
})

describe('menu import', () => {
  test('command line', () => {
    expect(() => parseArgs(['menus', '--plan', '/p.json'])).toThrow('Usage')
    expect(() => parseArgs(['apply', '--plan', '/p.json', '--settings', '/s.json'])).toThrow('Usage')
    const parsed = parseArgs(['menus', '--plan', '/p.json', '--settings', '/s.json', '--dry-run'])
    expect(writes(parsed.command, parsed.flags)).toBe(false)
    expect(writes('menus', new Set())).toBe(true)
  })

  test('refuses a settings file made for another plan', async () => {
    await expect(importMenus(payload, plan, { ...settings, planSha256: '0'.repeat(64) })).rejects.toThrow('Invalid import plan')
  })

  test('dry run writes nothing', async () => {
    const report = await importMenus(payload, plan, settings, { write: false })
    expect(report.counts).toMatchObject({ menus: 3, created: 3, failed: 0 })
    expect(await menus()).toHaveLength(0)
    expect((await payload.count({ collection: 'wp-import-runs', where: { runId: { like: 'wpimport-menus-' } }, overrideAccess: true })).totalDocs).toBe(1)
  })

  test('creates drafts with nesting, order, rewritten links and a report of every item that did not carry over', async () => {
    const report = await importMenus(payload, plan, settings, { runId: imported })
    expect(report.counts).toMatchObject({ menus: 3, created: 3, failed: 0 })
    const [main, footer, spare] = await menus()
    expect([main, footer, spare].map(menu => [menu.wpId, menu.location ?? null, menu._status])).toEqual([[11, 'header', 'draft'], [12, 'footer-primary', 'draft'], [13, null, 'draft']])
    expect(outline(main.items)).toEqual([
      'About [path /about/]',
      '  Our history [page]',
      '    Dues & fees [page]',
      '    Deep link [url https://deep.example.invalid/]',
      'Events [path /events/]',
      'More [heading]',
      '  Shop [url https://shop.example.invalid/store?ref=menu]',
      '  Write to us [url mailto:club@example.invalid]',
      'Orphan [page]',
    ])
    expect(main.items[0].children[0].page).toBe(await pageId(1006))
    expect(outline(footer.items)).toEqual(['A Club Story [path /news/club-story-2004/]'])
    expect(outline(spare.items)).toEqual(['Anchor [path /pages/history/#board]'])
    expect(report.findings.map(finding => [finding.item, finding.reason, finding.outcome]).sort()).toEqual([
      [9004, 'nesting-too-deep', 'moved'], [9003, 'target-not-published', 'kept'], [9009, 'not-in-plan', 'dropped'],
      [9010, 'parent-missing', 'moved'], [9010, 'target-not-published', 'kept'], [9012, 'no-public-route', 'dropped'], [9013, 'no-new-path', 'dropped'],
    ].sort())
    // Nothing reaches visitors until an editor publishes.
    expect((await payload.find({ collection: 'menus', overrideAccess: false })).totalDocs).toBe(0)
  })

  test('a re-run is a no-op and an edited menu is left alone', async () => {
    const again = await importMenus(payload, plan, settings, { runId: runId('again') })
    expect(again.menus.map(menu => [menu.action, menu.reason])).toEqual([['skipped', 'unchanged'], ['skipped', 'unchanged'], ['skipped', 'unchanged']])
    const spare = (await menus())[2]
    const before = outline((await menus())[0].items)
    await payload.update({ collection: 'menus', id: spare.id, data: { name: 'Renamed by an editor' }, draft: true, overrideAccess: true })
    const changed = structuredClone(settings)
    for (const menu of changed.menus) menu.name += ' (new)'
    const update = await importMenus(payload, plan, changed, { runId: runId('update') })
    expect(Object.fromEntries(update.menus.map(menu => [menu.wpId, menu.reason ?? menu.action]))).toEqual({ 11: 'updated', 12: 'updated', 13: 'locally-edited' })
    expect((await rollback(payload, runId('update'))).refusals).toEqual([])
    expect((await menus()).map(menu => menu.name)).toEqual(['Main menu', 'Footer links', 'Renamed by an editor'])
    expect(outline((await menus())[0].items)).toEqual(before) // all three levels survive the restore
  })

  test('a dropped parent keeps its whole submenu, a menu in two places takes the header, and a draft link protects its page', async () => {
    const item = (wpId: number, parent: number | null, path?: string) => ({ wpId, parent, order: wpId, title: `Item ${wpId}`, ...(path ? { path } : { unresolved: 'taxonomy' }) })
    const extra = { ...settings, menus: [{ termId: 14, name: 'Hoisted', locations: ['mobile-menu', 'footer-menu', 'secondary-menu'], items: [
      { ...item(1, null), title: '' }, item(2, 1, '/events'), item(3, 2, '/about'),
    ] }] }
    await purgeMenus()
    const report = await importMenus(payload, plan, extra, { runId: runId('hoist') })
    expect(report.menus[0]).toMatchObject({ location: 'footer-primary', items: 2, unusedLocations: ['mobile-menu', 'secondary-menu'] })
    expect(outline((await menus())[0].items)).toEqual(['Item 2 [path /events/]', '  Item 3 [path /about/]'])
    const live = await payload.create({ collection: 'menus', data: { name: 'Manual', _status: 'published' } as never, overrideAccess: true })
    await payload.update({ collection: 'menus', id: live.id, draft: true, overrideAccess: true, data: { items: [{ label: 'History', type: 'page', page: await pageId(1006) }] } as never })
    expect((await rollback(payload, applied, { discardEdits: true })).refusals.map(entry => entry.reason)).toContain('referenced-by-other-documents')
    await purgeMenus()
    await importMenus(payload, plan, settings, { runId: runId('restore') })
  })

  test('the website reads a published menu and hides links to unpublished pages', async () => {
    const main = (await menus())[0]
    await payload.update({ collection: 'menus', id: main.id, data: { _status: 'published' }, overrideAccess: true })
    // The same query the website sends, answered by Payload as an anonymous visitor.
    const client = createPayloadClient({ origin: 'http://127.0.0.1:3010', fetch: async input => {
      const url = new URL(String(input))
      expect(url.pathname).toBe('/api/menus')
      const found = await payload.find({ collection: 'menus', overrideAccess: false, depth: 1, where: { and: [{ _status: { equals: 'published' } }, { location: { exists: true } }] }, populate: { pages: { slug: true, _status: true } } })
      return Response.json(found)
    } })
    const header = (await client.navigation()).header!
    expect(header.map(item => item.label)).toEqual(['About', 'Events', 'More']) // 'Orphan' links to a draft page
    expect(header[0].children[0]).toMatchObject({ label: 'Our history', href: '/pages/history/' })
    // Page 1002 is still a draft: its menu entry is not offered to visitors.
    expect(header[0].children[0].children.map(item => item.label)).toEqual(['Deep link'])
  })

  test('rollback removes the imported menus, and the pages they link to stay protected until then', async () => {
    const early = await rollback(payload, applied, { discardEdits: true })
    expect(early.ok).toBe(false)
    expect(early.refusals.map(item => item.reason)).toContain('referenced-by-other-documents')
    const undone = await rollback(payload, runId('restore'), { discardEdits: true })
    expect(undone).toMatchObject({ ok: true, deleted: 3 })
    expect(await menus()).toHaveLength(0)
  })
})
