import type { CollectionConfig, Field, Validate } from 'payload'
import { publishedOrStaff, staffOnly } from '@/access/rules'
import { editorialAccess, wpImportFields } from './shared'

// Site navigation: one menu per location, with ordered items nested up to `menuDepth` levels. A location without a
// published menu keeps the website's built-in links, so nothing changes until an editor publishes one.
export const menuLocations = ['header', 'footer-primary', 'footer-secondary'] as const
export const menuDepth = 3
export const menuItemTypes = ['page', 'path', 'url', 'heading'] as const

/** A link to this site: one leading slash, no query or dot segments, optionally a fragment. */
export const sitePath = /^\/(?!\/)[a-zA-Z0-9/_-]*(?:#[a-zA-Z0-9_-]*)?$/
export const externalUrl = /^(?:https?:\/\/[^\s\\]+|mailto:[^\s\\]+@[^\s\\]+|tel:\+?[0-9().-]+)$/

const typeOf = (sibling: unknown) => (sibling as { type?: string } | undefined)?.type
const validPage: Validate = (value: unknown, { siblingData }) => typeOf(siblingData) !== 'page' || !!value || 'Choose the page this item links to.'
const validPath: Validate = (value: unknown, { siblingData }) =>
  typeOf(siblingData) !== 'path' || typeof value === 'string' && sitePath.test(value) || 'Use a path on this site, such as /events/.'
const validUrl: Validate = (value: unknown, { siblingData }) =>
  typeOf(siblingData) !== 'url' || typeof value === 'string' && externalUrl.test(value) || 'Use a full http(s), mailto or tel link.'
const only = (type: string) => ({ condition: (_: unknown, sibling: unknown) => typeOf(sibling) === type })

// Each level needs its own name: Drizzle relations of nested arrays collide otherwise.
export const menuLevels = ['items', 'children', 'subitems'] as const
const items = (name: string, level: number): Field => ({
  name, type: 'array', maxRows: 100, label: level === 1 ? 'Items' : 'Sub-items',
  labels: level === 1 ? { singular: 'Item', plural: 'Items' } : { singular: 'Sub-item', plural: 'Sub-items' },
  admin: { description: level === 1 ? 'Drag to reorder.' : undefined },
  fields: [
    { name: 'label', type: 'text', required: true, maxLength: 120 },
    { name: 'type', type: 'select', required: true, defaultValue: 'page', options: [
      { label: 'Page', value: 'page' }, { label: 'Path on this site', value: 'path' }, { label: 'External link', value: 'url' }, { label: 'Heading (no link)', value: 'heading' },
    ] },
    { name: 'page', type: 'relationship', relationTo: 'pages', validate: validPage as never, admin: { ...only('page'), description: 'Hidden from visitors until the page is published.' } },
    { name: 'path', type: 'text', maxLength: 500, validate: validPath as never, admin: only('path') },
    { name: 'url', type: 'text', maxLength: 2000, validate: validUrl as never, admin: only('url') },
    ...(level < menuDepth ? [items(menuLevels[level], level + 1)] : []),
  ],
})

export const Menus: CollectionConfig = {
  slug: 'menus',
  admin: { useAsTitle: 'name', defaultColumns: ['name', 'location', '_status'] },
  // Drafts are validated too: a draft saved with a broken link would otherwise fail only at publish time.
  versions: { drafts: { validate: true } },
  access: { ...editorialAccess, read: publishedOrStaff, readVersions: staffOnly },
  fields: [
    { name: 'name', type: 'text', required: true, maxLength: 120 },
    { name: 'location', type: 'select', unique: true, options: [
      { label: 'Header', value: 'header' }, { label: 'Footer: first column', value: 'footer-primary' }, { label: 'Footer: second column', value: 'footer-secondary' },
    ], admin: { description: 'Where the published menu appears. One menu per location; leave empty to keep it unused.' } },
    items('items', 1),
    ...wpImportFields,
  ],
}
