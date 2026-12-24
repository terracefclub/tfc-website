// Browser test of navigation menus: the admin menu editor, then the website's header and footer on desktop, by keyboard and on an
// emulated touch phone. Starts its own CMS (next dev) and website (the built web/build) on its own loopback ports and stops them.
// Deletes every menu in the local database, so it runs only against the local profile. From cms/, after `bun run build` in web/:
//   direnv exec . tools/local-up && direnv exec . tools/with-local bun run migrate && direnv exec . tools/with-local bun run bootstrap:local
//   direnv exec . tools/with-local bun tools/test-menus-browser.ts
// Set TERRACE_TEST_SCREENSHOTS to an existing directory to keep screenshots.
import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, devices, type Locator, type Page } from 'playwright'
import { stopOwnedGroup } from '../../tools/release/child'
import { isLocalDatabase } from './local-database'

const cms = fileURLToPath(new URL('..', import.meta.url)), web = join(cms, '../web')
const cmsOrigin = `http://127.0.0.1:${process.env.TERRACE_TEST_CMS_PORT || 3947}`
const webOrigin = `http://127.0.0.1:${process.env.TERRACE_TEST_WEB_PORT || 3948}`
const email = process.env.CMS_BOOTSTRAP_EMAIL, password = process.env.CMS_BOOTSTRAP_PASSWORD
if (process.env.CMS_LOCAL_BOOTSTRAP !== '1' || !isLocalDatabase(process.env.DATABASE_URI) || !email || !password) throw new Error('Run through tools/with-local against the local database.')
const shots = process.env.TERRACE_TEST_SCREENSHOTS

let count = 0, stage = 'start'
const assert = (condition: unknown, message: string) => { if (!condition) throw new Error(`Assertion failed: ${message}`); count++ }
const children: ChildProcess[] = []
const stopServers = () => Promise.all(children.map(child => child.pid ? stopOwnedGroup(child.pid) : undefined))
// The servers are detached groups: an interrupted run has to stop them itself.
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void stopServers().finally(() => process.exit(1)) })
async function serve(command: string, args: string[], cwd: string, env: Record<string, string>, ready: string) {
  // Refuse a port somebody else is using rather than test (and later seem to own) their server.
  if (await fetch(ready, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false)) throw new Error(`Port in use: ${ready}`)
  const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: 'ignore', detached: true })
  children.push(child)
  for (let attempt = 0; attempt < 90; attempt++) {
    if (child.exitCode !== null) break
    try { if ((await fetch(ready, { signal: AbortSignal.timeout(60_000) })).ok) return } catch { /* starting */ }
    await delay(1000)
  }
  throw new Error(`Server did not start: ${ready}`)
}

const field = (page: Page, path: string) => page.locator(`#field-${path}`)
async function choose(page: Page, path: string, option: string) {
  await field(page, path).locator('.rs__control').click()
  await page.locator('.rs__option', { hasText: option }).first().click()
}
/** Adds a row to the array at `path` and fills it as a path link. */
async function addItem(page: Page, path: string, index: number, label: string, target: string) {
  // The array's own button is the last direct one: nested arrays have theirs inside the rows.
  await field(page, path).locator(':scope > .array-field__add-row').click()
  const name = `${path.replace(/^field-/, '')}__${index}`
  await field(page, `${name}__label`).fill(label)
  await choose(page, `${name}__type`, 'Path on this site')
  await field(page, `${name}__path`).fill(target)
}
const saved = (page: Page) => page.waitForResponse(response => /\/api\/menus(\/\d+)?(\?|$)/.test(response.url()) && ['POST', 'PATCH'].includes(response.request().method()))

const focused = (locator: Locator) => locator.evaluate(node => node === document.activeElement)
const focusVisible = (locator: Locator) => locator.evaluate(node => node.matches(':focus-visible') && getComputedStyle(node).outlineStyle !== 'none' && parseFloat(getComputedStyle(node).outlineWidth) > 0)
async function tabTo(page: Page, locator: Locator) {
  for (let i = 0; i < 40; i++) { if (await focused(locator)) return; await page.keyboard.press('Tab') }
  throw new Error('Not reachable with Tab')
}

const browser = await chromium.launch({ headless: true, executablePath: process.env.TERRACE_TEST_BROWSER_BINARY || undefined, handleSIGINT: false, handleSIGTERM: false })
try {
  stage = 'start CMS'
  await serve(join(cms, 'node_modules/.bin/next'), ['dev', '--hostname', '127.0.0.1', '--port', new URL(cmsOrigin).port], cms, { CMS_ORIGIN: cmsOrigin }, `${cmsOrigin}/api/menus`)

  stage = 'admin sign-in'
  const admin = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage()
  admin.setDefaultTimeout(60_000)
  await admin.goto(`${cmsOrigin}/admin/login`)
  await admin.locator('#field-email').fill(email)
  await admin.locator('#field-password').fill(password)
  await admin.locator('form button[type=submit]').click()
  await admin.waitForURL(url => !url.pathname.endsWith('/login'))
  const headers = { Origin: cmsOrigin }
  const wipe = async () => assert((await admin.request.delete(`${cmsOrigin}/api/menus?where[id][exists]=true`, { headers })).ok(), 'menus cleared')
  await wipe()

  stage = 'create a three-level menu'
  await admin.goto(`${cmsOrigin}/admin/collections/menus/create`)
  await field(admin, 'name').fill('Header')
  await choose(admin, 'location', 'Header')
  await addItem(admin, 'items', 0, 'Visit', '/about/')
  await addItem(admin, 'items__0__children', 0, 'Shows', '/shows-archive/')
  await addItem(admin, 'items__0__children__0__subitems', 0, 'Posters', '/newsletter/')
  await addItem(admin, 'items', 1, 'Events', '/events/')
  // A heading: no link of its own.
  await addItem(admin, 'items', 2, 'More', '/contact/')
  await choose(admin, 'items__2__type', 'Heading')
  await addItem(admin, 'items__2__children', 0, 'Contact', '/contact/')

  stage = 'reorder'
  await admin.locator('#items-row-1 .array-actions__button').first().click()
  await admin.locator('.popup__content').getByRole('button', { name: 'Move Up' }).click()
  assert(await field(admin, 'items__0__label').inputValue() === 'Events' && await field(admin, 'items__1__label').inputValue() === 'Visit', 'the editor moved Events above Visit')
  if (shots) await admin.screenshot({ path: join(shots, 'admin-menu.png'), fullPage: true })

  stage = 'publish'
  const published = saved(admin)
  await admin.getByRole('button', { name: 'Publish changes' }).click()
  assert((await published).ok(), 'publish succeeded')
  const stored = await (await admin.request.get(`${cmsOrigin}/api/menus?where[location][equals]=header`, { headers })).json()
  const menu = stored.docs[0]
  assert(menu._status === 'published' && menu.items.map((item: any) => item.label).join() === 'Events,Visit,More', 'the published order is stored')
  assert(menu.items[1].children[0].subitems[0].label === 'Posters', 'the third level is stored')
  for (const [name, location] of [['Footer one', 'footer-primary'], ['Footer two', 'footer-secondary']]) {
    assert((await admin.request.post(`${cmsOrigin}/api/menus`, { headers, data: { name, location, _status: 'published', items: [{ label: `${name} group`, type: 'heading', children: [{ label: `${name} link`, type: 'path', path: '/about/' }] }] } })).ok(), 'footer menu created')
  }

  stage = 'start website'
  // Started after publishing, so its one-minute menu cache cannot hold an older answer.
  await serve('node', ['build'], web, { HOST: '127.0.0.1', PORT: new URL(webOrigin).port, ORIGIN: webOrigin, CMS_ORIGIN: cmsOrigin, CONTENT_SOURCE: 'cms' }, `${webOrigin}/about/`)

  const open = async (options: Parameters<typeof browser.newContext>[0]) => {
    const page = await (await browser.newContext(options)).newPage()
    page.setDefaultTimeout(15_000)
    await page.goto(`${webOrigin}/contact/`)
    await page.locator('.nav-group.enhanced').first().waitFor({ state: 'attached' }) // hydrated
    return page
  }
  const parts = (page: Page) => {
    const nav = page.getByRole('navigation', { name: 'Primary navigation' })
    return { nav, visit: nav.getByRole('button', { name: 'Visit submenu' }), more: nav.getByRole('button', { name: 'More' }),
      shows: nav.getByRole('link', { name: 'Shows' }), posters: nav.getByRole('link', { name: 'Posters' }), contact: nav.getByRole('link', { name: 'Contact' }) }
  }
  const expanded = async (button: Locator) => await button.getAttribute('aria-expanded') === 'true'

  stage = 'desktop'
  const desktop = await open({ viewport: { width: 1280, height: 800 } })
  let ui = parts(desktop)
  assert((await ui.nav.locator(':scope > a, :scope > .nav-group > a, :scope > .nav-group > button:not([aria-label]) > span:first-child').allTextContents()).map(text => text.trim().replace(/ ↗$/, '')).join() === 'Events,Visit,More,Support Terrace', 'header order')
  assert(!await ui.shows.isVisible() && !await ui.contact.isVisible() && !await expanded(ui.visit), 'submenus start closed')
  await ui.visit.click()
  assert(await expanded(ui.visit) && await ui.shows.isVisible() && await ui.posters.isVisible(), 'click opens both lower levels')
  if (shots) await desktop.screenshot({ path: join(shots, 'site-desktop-open.png') })
  await ui.more.click()
  assert(await ui.contact.isVisible() && !await ui.shows.isVisible(), 'opening another submenu closes the first')
  await desktop.locator('main').click({ position: { x: 5, y: 5 } })
  assert(!await ui.contact.isVisible() && !await expanded(ui.more), 'a click outside closes')
  const footer = desktop.locator('.site-footer')
  for (const name of ['Footer one', 'Footer two']) assert(await footer.getByText(`${name} group`).isVisible() && await footer.getByRole('link', { name: `${name} link` }).isVisible(), `${name} is shown`)
  assert(await footer.locator('button').count() === 0, 'footer headings are not dead buttons')

  stage = 'keyboard'
  await desktop.goto(`${webOrigin}/contact/`)
  await desktop.locator('.nav-group.enhanced').first().waitFor({ state: 'attached' })
  await tabTo(desktop, ui.visit)
  assert(await focusVisible(ui.visit), 'focus is visible on the toggle')
  for (const key of ['Enter', 'Space']) {
    await desktop.keyboard.press(key)
    assert(await expanded(ui.visit) && await ui.shows.isVisible(), `${key} opens`)
    await desktop.keyboard.press(key)
    assert(!await expanded(ui.visit) && !await ui.shows.isVisible(), `${key} closes`)
  }
  await desktop.keyboard.press('Enter')
  await desktop.keyboard.press('Tab')
  assert(await focused(ui.shows) && await focusVisible(ui.shows), 'Tab moves into the submenu with visible focus')
  await desktop.keyboard.press('Tab')
  assert(await focused(ui.posters), 'Tab reaches the third level')
  await desktop.keyboard.press('Escape')
  assert(!await expanded(ui.visit) && !await ui.shows.isVisible() && await focused(ui.visit), 'Escape closes and returns focus to the toggle')
  await desktop.keyboard.press('Enter')
  await tabTo(desktop, ui.more)
  assert(!await expanded(ui.visit), 'tabbing away closes')
  await desktop.keyboard.press('Enter')
  await desktop.keyboard.press('Tab')
  assert(await focused(ui.contact), 'a heading submenu is reachable')
  await desktop.keyboard.press('Enter')
  await desktop.waitForURL(`${webOrigin}/contact/`)
  await ui.contact.waitFor({ state: 'hidden' })
  assert(!await expanded(ui.more), 'following a link closes the submenu')

  stage = 'phone touch'
  const phone = await open({ ...devices['iPhone 13'] })
  ui = parts(phone)
  const menuButton = phone.locator('.menu-toggle')
  assert(!await ui.visit.isVisible(), 'the phone menu starts closed')
  await menuButton.tap()
  assert(await ui.visit.isVisible() && !await ui.shows.isVisible(), 'submenus start collapsed on the phone')
  for (const button of [ui.visit, ui.more]) { const box = (await button.boundingBox())!; assert(box.width >= 44 && box.height >= 44, 'touch target size') }
  await ui.visit.tap()
  assert(await expanded(ui.visit) && await ui.shows.isVisible() && await ui.posters.isVisible(), 'tap opens')
  const width = phone.viewportSize()!.width
  for (const link of [ui.shows, ui.posters]) { const box = (await link.boundingBox())!; assert(box.x >= 0 && box.x + box.width <= width, 'submenu stays on screen') }
  assert(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no horizontal overflow')
  if (shots) await phone.screenshot({ path: join(shots, 'site-phone-open.png') })
  await ui.visit.tap()
  assert(!await ui.shows.isVisible(), 'a second tap closes')
  await ui.visit.tap()
  await ui.more.tap() // below the open submenu: it must not move away before the tap lands
  assert(await expanded(ui.more) && await ui.contact.isVisible() && !await ui.shows.isVisible(), 'one tap switches submenus')
  await ui.contact.tap()
  await ui.more.waitFor({ state: 'hidden' })
  assert(await menuButton.getAttribute('aria-expanded') === 'false', 'following a link closes the phone menu')
  await menuButton.tap()
  await ui.visit.tap()
  await phone.keyboard.press('Escape')
  assert(!await expanded(ui.visit) && await ui.visit.isVisible(), 'Escape closes the submenu first')
  await phone.keyboard.press('Escape')
  assert(!await ui.visit.isVisible(), 'and then the phone menu')

  stage = 'wide touch screen'
  const tablet = await open({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true })
  ui = parts(tablet)
  await ui.visit.tap()
  assert(await ui.shows.isVisible(), 'tap opens on a tablet')
  await tablet.locator('main').tap({ position: { x: 5, y: 300 } })
  assert(!await ui.shows.isVisible(), 'a tap outside closes on a tablet')

  stage = 'without JavaScript'
  const plain = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, javaScriptEnabled: false })).newPage()
  await plain.goto(`${webOrigin}/about/`)
  await parts(plain).visit.focus()
  assert(await parts(plain).shows.isVisible(), 'submenus still open on focus')

  await wipe()
  console.log(`Menu browser test passed: ${count} assertions.`)
} catch (error) {
  console.error(`Menu browser test failed at "${stage}":`, error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await browser.close()
  await stopServers()
}
