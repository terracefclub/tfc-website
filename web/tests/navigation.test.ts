import { describe, expect, test } from 'bun:test';
import { createNavigationCache } from '../src/lib/server/navigation';
import { createPayloadClient, type Navigation } from '../src/lib/server/payload';

const client = (docs: unknown[]) => createPayloadClient({ origin: 'https://cms.invalid', fetch: async () => Response.json({ docs, hasNextPage: false }) });
const menu = (location: string | null, items: unknown[], status = 'published') => ({ _status: status, location, name: 'm', items });

describe('CMS navigation', () => {
  test('keeps order and nesting, and leaves out what a visitor cannot follow', async () => {
    const result = await client([
      menu('header', [
        { label: 'About', type: 'page', page: { slug: 'about-us', _status: 'published' }, children: [{ label: 'Events', type: 'path', path: '/events/' }] },
        { label: 'Draft page', type: 'page', page: 7 },
        { label: 'Group', type: 'heading', children: [{ label: 'Out', type: 'url', url: 'https://example.invalid/' }] },
        { label: 'Empty group', type: 'heading' },
        { label: 'Script', type: 'url', url: 'javascript:alert(1)' },
        { label: 'Off site path', type: 'path', path: '//example.invalid' },
      ]),
      menu('footer-primary', [{ label: 'Nothing usable', type: 'page', page: 7 }]),
      menu(null, [{ label: 'Unplaced', type: 'path', path: '/about/' }]),
    ]).navigation();
    expect(result).toEqual({ header: [
      { label: 'About', href: '/pages/about-us/', children: [{ label: 'Events', href: '/events/', children: [] }] },
      { label: 'Group', children: [{ label: 'Out', href: 'https://example.invalid/', external: true, children: [] }] },
    ] });
  });

  test('refuses an unpublished menu', async () => {
    await expect(client([menu('header', [], 'draft')]).navigation()).rejects.toThrow();
  });

  test('caches answers, and an outage keeps the last good menus or falls back to the built-in links', async () => {
    let time = 0, calls = 0, fail = true;
    const good: Navigation = { header: [{ label: 'A', href: '/about/', children: [] }] };
    const load = createNavigationCache(async () => { calls++; if (fail) throw new Error('down'); return good; }, { now: () => time });
    expect(await load()).toEqual({});
    expect(await load()).toEqual({});
    expect(calls).toBe(1);
    fail = false; time = 10_000;
    expect(await load()).toEqual(good);
    time = 69_999;
    expect(await load()).toEqual(good);
    expect(calls).toBe(2);
    fail = true; time = 70_000;
    expect(await load()).toEqual(good);
    expect(calls).toBe(3);
  });
});
