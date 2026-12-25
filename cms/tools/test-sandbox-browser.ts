// Opens two pull-request sandboxes in a real browser exactly as Womb's `tools/website-sandbox browse` prints it, signs in to
// the first and proves that the second, unmerged code on a sibling subdomain, can neither read nor plant its session cookies,
// nor plant any cookie for production's and staging's domain.
// Usage (docs/local-preview.md): bun tools/test-sandbox-browser.ts FORWARDED_PORT SPKI_FINGERPRINT ACCOUNTS_FILE PR OTHER_PR
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright'

const [port, fingerprint, accountsFile, first, second] = process.argv.slice(2)
if (!/^\d{4,5}$/.test(port ?? '') || !/^[A-Za-z0-9+/]{43}=$/.test(fingerprint ?? '') || !accountsFile || ![first, second].every((value) => /^[1-9]\d{0,5}$/.test(value ?? '')) || first === second) {
  console.error('usage: bun tools/test-sandbox-browser.ts FORWARDED_PORT SPKI_FINGERPRINT ACCOUNTS_FILE PR OTHER_PR')
  process.exit(2)
}
const domain = process.env.TERRACE_SANDBOX_DOMAIN || 'terrace-sandboxes.example'
const names = (number: string) => ({ web: `https://pr-${number}.${domain}`, cms: `https://cms-pr-${number}.${domain}` })
const victim = names(first!), attacker = names(second!)
// Synthetic sandbox accounts: used here only, never printed.
const accounts = new Map(readFileSync(accountsFile, 'utf8').trim().split('\n').map((line) => line.split('\t') as [string, string]))
const profile = mkdtempSync(join(tmpdir(), 'terrace-sandbox-browser-'))
let count = 0
const assert = (condition: unknown, message: string) => { if (!condition) throw new Error(message); count++ }

const context = await chromium.launchPersistentContext(profile, {
  headless: true,
  serviceWorkers: 'block',
  // The two switches that `browse` prints; nothing else relaxes certificate checks.
  args: [`--host-resolver-rules=MAP *.${domain}:443 127.0.0.1:${port}`, `--ignore-certificate-errors-spki-list=${fingerprint}`],
})
async function keycloak(page: Page, username: string) {
  await page.locator('#username').fill(username)
  await page.locator('#password').fill(accounts.get(username) ?? '')
  await page.locator('#kc-login').click()
}
const session = async (url: string, prefix: string) => (await context.cookies(url)).filter((cookie) => cookie.name.startsWith(prefix) && !cookie.name.endsWith('_login'))
// From the page: Playwright's own request client does not know the printed host mapping.
const editor = async (page: Page) => {
  await page.goto(`${victim.cms}/admin`)
  return page.evaluate(async () => (await (await fetch('/api/users/me', { credentials: 'include' })).json()).user) as Promise<{ role?: string } | null>
}
const memberPage = async (page: Page) => { await page.goto(`${victim.web}/members/`); return new URL(page.url()).pathname === '/members/' }

try {
  const page = await context.newPage()
  const response = await page.goto(`${victim.web}/`)
  assert(response?.ok() && response.headers()['x-terrace-environment'] === `pr-${first}`, 'The printed browser command did not open the sandbox')
  await page.goto(`${victim.web}/auth/login`)
  await keycloak(page, 'local-member')
  await page.waitForURL((url) => url.origin === victim.web && url.pathname.startsWith('/members'))
  // The editor is another account: without this, Keycloak asks the member it still knows to re-authenticate.
  await context.clearCookies({ domain: `id-pr-${first}.${domain}` })
  await page.goto(`${victim.cms}/admin/login`)
  await page.getByRole('button', { name: 'Sign in with Terrace', exact: true }).click()
  await keycloak(page, 'local-editorial-editor')
  await page.waitForURL((url) => url.origin === victim.cms && url.pathname.startsWith('/admin') && url.pathname !== '/admin/login', { timeout: 60_000 })
  assert((await editor(page))?.role === 'editor', 'Editor sign-in failed')

  const held = [...await session(victim.web, '__Host-terrace_member'), ...await session(victim.cms, '__Host-terrace_cms_')]
  assert(held.length === 2, 'Expected one member and one editor session cookie')
  for (const cookie of held) assert(cookie.secure && cookie.httpOnly && cookie.path === '/' && !cookie.domain.startsWith('.'), `${cookie.name} is not host-only`)

  // The other sandbox: what would any page or server there see, and what can it leave behind?
  await page.goto(`${attacker.web}/`)
  const visible = [...(await context.cookies(attacker.web)).map((cookie) => cookie.name), await page.evaluate(() => document.cookie)].join(' ')
  assert(!/terrace_(member|cms)/.test(visible), 'A sibling sandbox can read a session cookie')
  const parents = [domain]
  const planted = held.flatMap(({ name }) => parents.map((parent) => `${name}=planted; Domain=${parent}; Path=/; Secure`))
  await page.evaluate((cookies) => { for (const cookie of cookies) document.cookie = cookie }, [...planted, ...parents.map((parent, index) => `control_${index}=script; Domain=${parent}; Path=/; Secure`)])
  await page.route(`${attacker.web}/plant`, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: 'planted',
    headers: { 'Set-Cookie': [...planted.map((cookie) => `${cookie}; HttpOnly`), `control_header=header; Domain=${domain}; Path=/; Secure`].join('\n') } }))
  await page.goto(`${attacker.web}/plant`)
  await page.evaluate(() => { for (const parent of ['terracefclub.org', 'staging.terracefclub.org', 'id.prod.terracefclub.org']) document.cookie = `KEYCLOAK_IDENTITY=planted; Domain=${parent}; Path=/; Secure` })
  assert((await context.cookies(['https://terracefclub.org/', 'https://staging.terracefclub.org/', 'https://id.prod.terracefclub.org/'])).length === 0, 'A sandbox can plant cookies for the real site')
  // Same-site requests carry the victim's cookies, so its own Origin check has to refuse them.
  await page.evaluate(async (urls) => { for (const url of urls) await fetch(url, { method: 'POST', mode: 'no-cors', credentials: 'include' }).catch(() => undefined) },
    [`${victim.web}/auth/logout`, `${victim.cms}/api/editorial/logout`])

  const reached = (await context.cookies([victim.web, victim.cms])).filter((cookie) => cookie.name.startsWith('control_')).map((cookie) => cookie.name)
  // Ordinary cookies do get through, so the checks below would notice an unprotected session cookie.
  assert(new Set(reached).size === 2, 'The control cookies were not planted; this test proves nothing')
  const after = [...await session(victim.web, '__Host-terrace_member'), ...await session(victim.cms, '__Host-terrace_cms_')]
  assert(JSON.stringify(after.map(({ name, value }) => [name, value])) === JSON.stringify(held.map(({ name, value }) => [name, value])), 'A sibling sandbox changed a session cookie')
  assert(await memberPage(page), 'The member session did not survive')
  assert((await editor(page))?.role === 'editor', 'The editor session did not survive')
  console.log(`Sandbox browser checks passed: ${count} assertions; printed browser switches, member and editor sign-in, session cookies unreadable and unplantable from a sibling sandbox.`)
} finally {
  await context.close()
  rmSync(profile, { recursive: true, force: true })
}
