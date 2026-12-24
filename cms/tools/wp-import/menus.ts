// Imports the menus of the private site-settings file (web/tools/kinsta-site-settings.py) into the `menus` collection
// as drafts, in its own ledger run so `rollback --run ID` undoes it. Every item that cannot be carried over is listed
// in the report; nothing is dropped silently.
import type { Payload } from 'payload'
import { destinationFor, hashOf, validatePlan, type Plan, type PlanCollection } from '../../../web/tools/wp-import/plan-schema'
import { htmlToText } from '../../../web/tools/wp-import/sanitize'
import { externalUrl, menuDepth, menuLevels, menuLocations, sitePath } from '../../src/collections/Menus'
import { appExactRoutes } from '../../src/lib/route-manifest'
import { byWpId, claimRun, inTransaction, latestOf, newRunId, runIdPattern, stampVersionHash, type Doc } from './apply'

export type MenuItem = { label: string; type: 'page' | 'path' | 'url' | 'heading'; page?: string | number; path?: string; url?: string; children?: MenuItem[]; subitems?: MenuItem[] }
export type ItemFinding = { menu: number; item: number; label: string; reason: string; outcome: 'dropped' | 'heading' | 'moved' | 'kept' }
export type MenuOutcome = { wpId: number; name: string; location?: string; action: 'created' | 'updated' | 'skipped' | 'failed'; reason?: string; items: number; unusedLocations?: string[] }
export type MenusReport = {
  schemaVersion: 1; kind: 'wp-import-menus-report'; mode: 'dry-run' | 'apply'; runId: string | null; planSha256: string; writes: boolean
  counts: { menus: number; created: number; updated: number; skipped: number; failed: number; items: number; dropped: number; headings: number; moved: number; kept: number }
  menus: MenuOutcome[]; findings: ItemFinding[]
}

type SourceItem = { wpId: number; parent: number | null; order: number; title: string; path?: string; url?: string; unresolved?: string; oldUrl?: string }
type SourceMenu = { termId: number; name: string; locations?: string[]; items: SourceItem[] }

/** WordPress theme locations that have an equivalent here; any other menu is imported without a location. */
const themeLocations: Record<string, typeof menuLocations[number]> = { 'primary-menu': 'header', 'footer-menu': 'footer-primary', 'secondary-menu': 'footer-secondary' }

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const invalid = (): never => { throw new Error('Invalid import plan: site settings file') }
const optionalString = (value: unknown) => value === undefined || typeof value === 'string'

function sourceMenus(input: unknown, plan: Plan): SourceMenu[] {
  if (!isObject(input) || input.kind !== 'wp-site-settings' || input.schemaVersion !== 1 || input.planSha256 !== plan.planSha256 || !Array.isArray(input.menus) || input.menus.length > 100) return invalid()
  return input.menus.map(menu => {
    if (!isObject(menu) || !Number.isSafeInteger(menu.termId) || (menu.termId as number) <= 0 || typeof menu.name !== 'string' || !(menu.locations === undefined || Array.isArray(menu.locations) && menu.locations.every(value => typeof value === 'string')) || !Array.isArray(menu.items) || menu.items.length > 1000) return invalid()
    for (const item of menu.items) {
      if (!isObject(item) || !Number.isSafeInteger(item.wpId) || !Number.isSafeInteger(item.order) || !(item.parent === null || Number.isSafeInteger(item.parent)) || typeof item.title !== 'string' || !['path', 'url', 'unresolved', 'oldUrl'].every(key => optionalString(item[key]))) return invalid()
    }
    return menu as unknown as SourceMenu
  })
}

type Link = { type: MenuItem['type']; page?: string | number; path?: string; url?: string; warning?: string }

/** Where an item points on the new site, or why it cannot point anywhere. */
async function resolveLink(payload: Payload, plan: Plan, item: SourceItem): Promise<Link | { reason: string }> {
  if (item.url !== undefined) return externalUrl.test(item.url) && item.url.length <= 2000 ? { type: 'url', url: item.url } : { reason: 'unsupported-link' }
  let target = item.path
  if (target === undefined) {
    // A custom link to a page the new site builds by hand (/about, /contact, ...) has no redirect row but is a real route.
    if (item.unresolved === 'no-new-path' && item.oldUrl) {
      try {
        const url = new URL(item.oldUrl, 'https://placeholder.invalid')
        const path = url.pathname.replace(/\/$/, '') || '/'
        if (!url.search && appExactRoutes.includes(path)) target = path + url.hash
      } catch { /* reported below */ }
    }
    if (target === undefined) return { reason: (item.unresolved ?? 'unresolved').replace(/[^a-z0-9_-]/gi, '').slice(0, 40) || 'unresolved' }
  }
  const [base, ...fragment] = target.split('#')
  const anchor = fragment.length ? `#${fragment.join('#')}` : ''
  const redirect = plan.redirects.find(entry => entry.mode === 'redirect' && entry.destination === base)
  const source = redirect ?? plan.docs.find(doc => doc.collection !== 'media' && doc.collection !== 'initiatives' && destinationFor(doc.collection, String(doc.data.slug)) === base)
  let path = base, warning: string | undefined
  if (source) {
    const collection = source.collection as Exclude<PlanCollection, 'media'>
    const stored = await byWpId(payload, collection, source.wpId)
    if (!stored) return { reason: 'target-not-imported' }
    if (stored._status !== 'published') warning = 'target-not-published'
    if (collection === 'pages' && !anchor) return { type: 'page', page: stored.id, warning }
    // The stored slug wins: the applier renames a slug that was already taken.
    path = destinationFor(collection, String(stored.slug))
  }
  const linked = (path === '/' ? '/' : `${path}/`) + anchor
  return sitePath.test(linked) && linked.length <= 500 ? { type: 'path', path: linked, warning } : { reason: 'unsupported-path' }
}

type Node = Omit<MenuItem, 'children' | 'subitems'> & { nested: Node[] }

/** Orders items by WordPress menu order and nests them; broken or too-deep nesting is flattened and reported. */
async function buildItems(payload: Payload, plan: Plan, menu: SourceMenu, findings: ItemFinding[]): Promise<MenuItem[]> {
  const sorted = [...menu.items].sort((a, b) => a.order - b.order || a.wpId - b.wpId)
  const byId = new Map(sorted.map(item => [item.wpId, item]))
  const note = (item: SourceItem, reason: string, outcome: ItemFinding['outcome']) =>
    findings.push({ menu: menu.termId, item: item.wpId, label: label(item), reason, outcome })
  const label = (item: SourceItem) => htmlToText(item.title).replace(/\s+/g, ' ').trim().slice(0, 120)
  const parentOf = new Map<number, number | null>()
  for (const item of sorted) {
    const seen = new Set([item.wpId])
    let cursor = item.parent
    while (cursor !== null && byId.has(cursor) && !seen.has(cursor)) { seen.add(cursor); cursor = byId.get(cursor)!.parent }
    if (cursor !== null) note(item, byId.has(cursor) ? 'parent-cycle' : 'parent-missing', 'moved')
    parentOf.set(item.wpId, cursor === null ? item.parent : null)
  }
  const build = async (parent: number | null, level: number): Promise<Node[]> => {
    const out: Node[] = []
    for (const item of sorted.filter(candidate => parentOf.get(candidate.wpId) === parent)) {
      // At the deepest level, descendants become siblings that follow their parent.
      const deeper = await build(item.wpId, Math.min(level + 1, menuDepth))
      const children = level < menuDepth ? deeper : []
      const name = label(item)
      const link = name ? await resolveLink(payload, plan, item) : { reason: 'no-label' }
      if ('reason' in link) {
        const heading = !!name && children.length > 0
        // A "#" item that only opens a submenu is a heading by design, not a loss.
        if (!(heading && link.reason === 'placeholder')) note(item, link.reason, heading ? 'heading' : 'dropped')
        if (heading) out.push({ label: name, type: 'heading', nested: children })
        else out.push(...children) // a dropped parent must not take its submenu with it
      } else {
        const { warning, ...target } = link
        if (warning) note(item, warning, 'kept')
        out.push({ label: name, ...target, nested: children })
      }
      if (level === menuDepth) {
        for (const child of sorted.filter(candidate => parentOf.get(candidate.wpId) === item.wpId)) note(child, 'nesting-too-deep', 'moved')
        out.push(...deeper)
      }
    }
    return out
  }
  const named = (nodes: Node[], level: number): MenuItem[] => nodes.map(({ nested, ...item }) =>
    nested.length ? { ...item, [menuLevels[level]]: named(nested, level + 1) } : item)
  return named(await build(null, 1), 1)
}

const present = (value: unknown) => value === null || value === undefined || value === '' ? undefined : value
// Keeps each level's own field name: rollback writes this shape back.
function comparableItems(items: unknown): unknown[] | undefined {
  if (!Array.isArray(items) || !items.length) return undefined
  return items.map(item => ({
    label: present(item.label), type: present(item.type), path: present(item.path), url: present(item.url),
    page: present(typeof item.page === 'object' && item.page ? item.page.id : item.page), children: comparableItems(item.children), subitems: comparableItems(item.subitems),
  }))
}
/** The importer-managed fields of a menu in comparable form (row IDs and empty values dropped). */
export const menuData = (doc: Record<string, unknown>) => ({ name: doc.name ?? null, location: doc.location ?? null, items: comparableItems(doc.items) ?? [] })
export const menuHash = (doc: Record<string, unknown>) => hashOf({ wpId: Number(doc.wpId), ...menuData(doc) })

export async function importMenus(payload: Payload, planInput: unknown, settings: unknown, options: { write?: boolean; runId?: string; now?: () => Date } = {}): Promise<MenusReport> {
  const plan = validatePlan(planInput)
  const source = sourceMenus(settings, plan)
  const write = options.write !== false
  const now = options.now ?? (() => new Date())
  const runId = write ? options.runId ?? newRunId(now()) : null
  if (runId && !runIdPattern.test(runId)) throw new Error('Invalid run id.')
  const report: MenusReport = {
    schemaVersion: 1, kind: 'wp-import-menus-report', mode: write ? 'apply' : 'dry-run', runId, planSha256: plan.planSha256, writes: write,
    counts: { menus: source.length, created: 0, updated: 0, skipped: 0, failed: 0, items: 0, dropped: 0, headings: 0, moved: 0, kept: 0 }, menus: [], findings: [],
  }
  if (runId) {
    if ((await payload.find({ collection: 'wp-import-runs', where: { runId: { equals: runId } }, limit: 1, overrideAccess: true })).totalDocs) throw new Error('Run id already used.')
    await payload.create({ collection: 'wp-import-runs', overrideAccess: true, data: { runId, status: 'running', publish: false, startedAt: now().toISOString(), sourceSha256: plan.sourceSha256, planSha256: plan.planSha256 } })
  }
  const taken = new Set<string>()
  let sequence = 0
  for (const menu of source) {
    let outcome: MenuOutcome = { wpId: menu.termId, name: htmlToText(menu.name).trim().slice(0, 120) || `Menu ${menu.termId}`, action: 'skipped', items: 0 }
    try {
      const items = await buildItems(payload, plan, menu, report.findings)
      const count = (list: MenuItem[]): number => list.reduce((total, item) => total + 1 + count(item.children ?? item.subitems ?? []), 0)
      outcome.items = count(items)
      // A menu has one place here: the first theme location with an equivalent wins, header first. The rest are reported.
      const used = Object.keys(themeLocations).find(name => menu.locations?.includes(name))
      const wantedLocation = used ? themeLocations[used] : undefined
      const unused = (menu.locations ?? []).filter(name => name !== used)
      if (unused.length) outcome.unusedLocations = unused
      // The content hash is of the source mapping, so a location that is taken today does not look like a source change later.
      const contentHash = menuHash({ wpId: menu.termId, name: outcome.name, location: wantedLocation, items })
      const existing = await byWpId(payload, 'menus', menu.termId)
      let location = wantedLocation
      if (location) {
        const holder = (await payload.find({ collection: 'menus', where: { location: { equals: location } }, limit: 1, depth: 0, draft: false, overrideAccess: true })).docs[0] as Doc | undefined
        if (taken.has(location) || holder && holder.id !== existing?.id) { location = undefined; outcome.reason = 'location-taken' }
        else taken.add(location)
      }
      outcome.location = location
      const data = { name: outcome.name, location: location ?? null, items }
      const latest = existing ? await latestOf(payload, 'menus', existing.id) : undefined
      if (existing?.wpContentHash === contentHash) outcome = { ...outcome, reason: 'unchanged' }
      else if (existing && (!latest || menuHash(latest) !== latest.wpAppliedHash)) outcome = { ...outcome, reason: 'locally-edited' }
      else {
        outcome.action = existing ? 'updated' : 'created'
        if (runId) {
          sequence++
          await inTransaction(payload, async req => {
            await claimRun(payload, req, runId)
            const stamps = { wpId: menu.termId, wpContentHash: contentHash, wpImportRun: runId }
            const published = existing?._status === 'published'
            const doc = existing
              // A published menu receives the change as a draft, so visitors see nothing until an editor publishes it.
              ? await payload.update({ collection: 'menus', id: existing.id, data: { ...data, ...stamps } as never, overrideAccess: true, req, depth: 0, ...(published ? { draft: true } : {}) }) as unknown as Doc
              : await payload.create({ collection: 'menus', data: { ...data, ...stamps, _status: 'draft' } as never, overrideAccess: true, req, depth: 0 }) as unknown as Doc
            const hash = menuHash(doc)
            const hashes = { wpContentHash: contentHash, wpAppliedHash: hash, wpImportRun: runId }
            await payload.db.updateOne({ collection: 'menus', id: doc.id, data: hashes, req, returning: false } as never)
            await stampVersionHash(payload, req, 'menus', doc.id, hash)
            const preImage = existing
              ? { data: menuData(latest!), postStatus: existing._status ?? null, wpContentHash: existing.wpContentHash ?? null, wpAppliedHash: latest!.wpAppliedHash ?? null, wpImportRun: existing.wpImportRun ?? null }
              : { createdStatus: 'draft' }
            await payload.create({ collection: 'wp-import-journal', overrideAccess: true, req, data: { runId, sequence, collection: 'menus', docId: String(doc.id), wpId: menu.termId, action: existing ? 'updated' : 'created', preImage, postHash: hash } })
          })
        }
      }
    } catch {
      outcome = { ...outcome, action: 'failed', reason: 'write-failed' }
    }
    report.menus.push(outcome)
    report.counts[outcome.action]++
    report.counts.items += outcome.items
  }
  for (const finding of report.findings) report.counts[finding.outcome === 'heading' ? 'headings' : finding.outcome]++
  if (runId) {
    const run = (await payload.find({ collection: 'wp-import-runs', where: { runId: { equals: runId } }, limit: 1, overrideAccess: true })).docs[0]
    await payload.update({ collection: 'wp-import-runs', id: run.id, overrideAccess: true, data: { status: report.counts.failed ? 'failed' : 'completed', finishedAt: now().toISOString(), counts: report.counts } })
  }
  return report
}
