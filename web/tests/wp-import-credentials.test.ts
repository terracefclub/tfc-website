import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { credentialRule, parseAccepted, rowRule, scanImport, scanValue } from '../tools/wp-import/credential-scan';
import { scanSource } from '../tools/wp-import/credential-source';
import { buildPlan } from '../tools/wp-import/map';
import { convertBody } from '../tools/wp-import/sanitize';
import { fixtureXml } from '../tools/wp-import/write-fixture-plan';

// Every credential here is made up and assembled at run time, so no committed line looks like one.
const fake = ['Zq7v', 'K2mP', '9xLw'].join('');
const token = (prefix: string[]) => prefix.join('') + 'a1B2'.repeat(9);
const b64 = (value: string) => Buffer.from(value).toString('base64');
const quoted = (name: string, value: string) => `define( '${name}', '${value}' );`;
const serialized = (name: string, value: string) => `a:1:{s:${name.length}:"${name}";s:${value.length}:"${value}";}`;
const application = ['abcd', 'Ef1G', 'h2Ij', 'kL3m', 'nOpQ', '4rSt'].join(' ');

describe('each form is detected', () => {
  const cases: [string, string, string][] = [
    ['PHP define() of a password', quoted('DB_PASSWORD', fake), 'wp-config constant'],
    ['PHP define() of a salt', quoted('AUTH_SALT', `x ${fake}`), 'wp-config constant'],
    ['PHP define() in double quotes', `define("STRIPE_KEY", "${fake}");`, 'wp-config constant'],
    ['serialized PHP option', serialized('smtp_password', fake), 'serialized PHP value'],
    ['serialized PHP with escaped quotes', serialized('client_secret', fake).replaceAll('"', '\\"'), 'serialized PHP value'],
    ['serialized PHP "key"', serialized('license-key', fake), 'serialized PHP value'],
    ['application password', `Use ${application} for the phone app`, 'application password'],
    ['base64 around a define()', b64(quoted('DB_PASSWORD', fake)), 'credential wrapped in base64'],
    ['base64 twice', b64(b64(token(['gh', 'p_']))), 'credential wrapped in base64'],
    ['base64 handed to a decoder', `password = atob('${b64(fake)}')`, "value given to a credential's name"],
    ['GitHub token', token(['gh', 'p_']), 'known token format'],
    ['Stripe key', token(['sk_', 'live_']), 'known token format'],
    ['AWS key id', ['AK', 'IA', 'ABCDEFGH12345678'].join(''), 'known token format'],
    ['Google key', token(['AI', 'za']), 'known token format'],
    ['Slack token', token(['xo', 'xb-']), 'known token format'],
    ['JWT', token(['ey', 'J']), 'known token format'],
    ['private key', ['-----BEGIN ', 'PRIVATE KEY-----'].join(''), 'private key'],
    ['authorization header', `Authorization: ${['Bear', 'er'].join('')} ${fake}`, 'authorization header'],
    ['password on a command line', `curl -u club:${fake} https://example.invalid/`, 'password on a command line'],
    ['address with a password', `ftp://club:${fake}@files.example.invalid/`, 'address with a password'],
    ['assignment', `$db_password = '${fake}';`, "value given to a credential's name"],
    ['option row in SQL', `('mailserver_pass', '${fake}', 'yes')`, "value given to a credential's name"],
    ['sentence', `The wifi password is ${fake}`, 'credential in a sentence'],
    ['sentence with a plain word', 'The wifi password is sunshine.', 'credential in a sentence'],
    ['HTML markup and entities', `<p>Wifi <em>pass&#119;ord</em> is <strong>${fake}</strong></p>`, 'credential in a sentence'],
    ['curly quotes', `define(\u2018DB_PASSWORD\u2019, \u2018${fake}\u2019);`, 'wp-config constant'],
  ];
  const cell = (tag: string) => `<${tag}>WiFi password</${tag}>\n<${tag}>${fake}</${tag}>`;
  cases.push(
    ['table row', `<table><tr>${cell('td')}</tr></table>`, "value given to a credential's name"],
    ['header cell and value cell', `<tr><th>WiFi password:</th><td>${fake}</td></tr>`, "value given to a credential's name"],
    ['divs', cell('div'), "value given to a credential's name"],
    ['heading then paragraph', `<h3>WiFi password</h3><p>${fake}</p>`, "value given to a credential's name"],
    ['spaced assignment', `Password = ${fake}`, "value given to a credential's name"],
    ['spaced assignment to a setting', `DB_PASSWORD = ${fake}`, "value given to a credential's name"],
    ['database password', `db_password=${fake}`, "value given to a credential's name"],
    ['short pass name', `smtp_pass: ${fake}`, "value given to a credential's name"],
    ['for the wifi', `The password for the wifi is ${fake}`, 'credential in a sentence'],
    ['currently', `The password is currently ${fake}`, 'credential in a sentence'],
    ['plural', `The passwords are ${fake}`, 'credential in a sentence'],
    ['dash', `WiFi password - ${fake}`, 'credential in a sentence'],
    ['token in a link', `<a href="https://example.org/event?token=ab12cd34ef">RSVP</a>`, "value given to a credential's name"],
  );
  for (const [form, text, rule] of cases) test(form, () => expect(credentialRule(`Before.\n${text}`)).toBe(rule));

  test('real values wrapped in a page, as stored and as converted', () => {
    for (const body of [
      `<p>The password is ${fake}.</p>`, '<p>The password is Hunter2!x.</p>', `<p>The password is <strong>${fake}</strong></p>`, '<p>The wifi password is sunshine.</p>',
      '<p>The wifi password is <em>sunshine</em></p>', `<p>Password: ${fake}</p>`, `<p>Password = ${fake}</p>`, `<p>The token is ${fake}</p>`,
      `<p>Passwords are ${fake}</p>`, `<p>The password is a&lt;${fake}</p>`,
    ]) for (const text of [body, convertBody(body).html]) expect({ text, found: credentialRule(text) !== null }).toEqual({ text, found: true });
  });

  test('option and post meta rows: the name decides about the value beside it', () => {
    for (const row of [{ meta_key: '_smtp_password', meta_value: 'sunshine' }, { option_name: 'mailserver_pass', option_value: 'sunshine' }, { name: 'api_key', value: fake }]) {
      expect(scanValue(row, 'row').map(item => item.rule)).toEqual(["row under a credential's name"]);
    }
    expect(rowRule('_yoast_wpseo_focus_keyword', 'brunch')).toBeNull();
    expect(rowRule('meta_key', 'sponsors')).toBeNull();
  });

  test('a finding names a place and a rule, never the text, and its ID changes with the text', () => {
    const [first] = scanValue({ title: 'ok', tags: ['ok', token(['gh', 'p_'])] }, 'posts item 3');
    expect(first).toMatchObject({ place: 'posts item 3.tags[1]', rule: 'known token format' });
    expect(JSON.stringify(first)).not.toContain('a1B2');
    expect(scanValue(token(['gh', 'o_']), 'x')[0].id).not.toBe(first.id);
    expect(JSON.stringify(scanValue({ [token(['gh', 'p_'])]: 1 }, 'x'))).not.toContain('a1B2');
    expect(parseAccepted(first.id)).toEqual(new Set([first.id]));
    for (const bad of ['', 'all', `${first.id},`]) expect(parseAccepted(bad)).toBeNull();
  });
});

describe('benign content passes', () => {
  test('ordinary club writing', () => {
    const sentences = [
      'Members can reset their password from the sign-in page.', 'The password is available from the house manager', 'The password is required.',
      'The secret was revealed at dinner; the pass was extended.', 'Keynote: "A night of jazz"', 'Basic membership is open to all.',
      'that club will have been open from nine till five next year', 'Read https://princetonterraceclub.org/wp-content/uploads/2019/05/Spring-Newsletter-2019.pdf',
      "define('WP_DEBUG', 'false');", 'a:2:{s:5:"width";i:800;s:6:"height";i:600;}', 'Contact president@example.invalid or see https://example.invalid/@club',
      'Passport photos: bring two. Token of thanks to our sponsors!',
      '"Great year," said the secretary, "we are thrilled with it".', 'Our secretary, \u201cJane Smith\u201d, will take minutes.',
      'Secretary: jsmith26@princeton.edu', 'Call the secretary: 609-555-0100', 'Passover: 6:30pm in the dining room',
      'When the motion passed, "everyone cheered loudly" at once.', 'Compass: "North Star" theme night', 'Passes: 2024-25 season',
      'Basic 2024-2025 membership is open', 'The password is different.', 'The passphrase is posted: upstairs',
      '<table><tr><th>Password</th><th>Username</th></tr></table>',
      'The password was changed.', 'The password is required.', 'Wifi password: <em>ask at the desk</em>', 'The passcode is emailed',
      'Drink tokens are non-refundable.', 'Tokens are transferable.', 'Token - Redeemable.', 'Passwords for members are distributed.',
    ];
    // As typed, as stored in a page, and as the importer converts it.
    for (const sentence of sentences) for (const text of [sentence, `<p>${sentence}</p>`, convertBody(`<p>${sentence}</p>`).html]) {
      expect({ text, rule: credentialRule(text) }).toEqual({ text, rule: null });
    }
    const header = '<table><tbody><tr><td>Password</td><td>Username</td></tr></tbody></table>';
    for (const text of [header, convertBody(header).html]) expect(credentialRule(text)).toBeNull();
  });
  test("the importer's existing fixtures", () => {
    for (const file of [fixtureXml, fileURLToPath(new URL('./fixtures/wp-import/gates.wxr.xml', import.meta.url))]) {
      const xml = readFileSync(file, 'utf8');
      expect(scanImport(buildPlan(xml))).toEqual([]);
      expect(scanSource(xml)).toEqual([]);
    }
    const committed = (name: string) => JSON.parse(readFileSync(new URL(`../../cms/test/fixtures/${name}`, import.meta.url), 'utf8'));
    expect(scanImport(committed('wp-import-plan.synthetic.json'), committed('wp-site-settings.synthetic.json').menus)).toEqual([]);
  });
});

describe('the planner stops before writing a plan', () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'wp-credentials-')));
  afterAll(() => rmSync(directory, { recursive: true, force: true }));
  const original = readFileSync(fixtureXml, 'utf8');
  const run = (input: string, args: string[]) => spawnSync(process.execPath, [fileURLToPath(new URL('../tools/wp-import/import.ts', import.meta.url)), ...args], { input, encoding: 'utf8', timeout: 20_000 });
  const inBody = original.replace('Welcome to the fixture club.', `Welcome to the fixture club. ${quoted('DB_PASSWORD', fake)}`);
  const inOtherMeta = original.replace('</item>', `<wp:postmeta><wp:meta_key>_smtp_password</wp:meta_key><wp:meta_value><![CDATA[${fake}]]></wp:meta_value></wp:postmeta></item>`);

  test('a credential in imported text: status 1, no plan, place and rule only; an accepted ID lets it through', () => {
    expect(inBody).not.toBe(original);
    const out = join(directory, 'plan.json'), report = join(directory, 'report.json');
    const refused = run(inBody, ['plan', '--out', out, '--report', report]);
    expect(refused.status).toBe(1);
    expect(existsSync(out)).toBe(false);
    expect(refused.stderr).toMatch(/pages item \d+\.bodyHtml: wp-config constant \[[0-9a-f]{16}\]/);
    const written = readFileSync(report, 'utf8');
    for (const text of [refused.stdout, refused.stderr, written]) expect(text).not.toContain(fake);
    const ids = JSON.parse(written).credentialScan.refused.map((item: { id: string }) => item.id);
    expect(run(inBody, ['plan', '--out', out, '--accept-findings', ids.join(',')]).status).toBe(0);
    expect(existsSync(out)).toBe(true);
  });
  test('a credential only in what is not imported is reported, and the plan is written', () => {
    const out = join(directory, 'other.json');
    const result = run(inOtherMeta, ['plan', '--out', out]);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("meta_value: row under a credential's name");
    expect(result.stdout + result.stderr).not.toContain(fake);
    expect(readFileSync(out, 'utf8')).not.toContain(fake);
  });
  test('a refused plan leaves no link target, redirect or shortcode name in the report or on screen', () => {
    const key = token(['gh', 'p_']);
    const input = original.replace('Welcome to the fixture club.', `Welcome to the fixture club. <a href="/${key}">here</a> [${key} id="1"]`);
    const report = join(directory, 'refused.json');
    const result = run(input, ['plan', '--out', join(directory, 'none.json'), '--report', report]);
    expect(result.status).toBe(1);
    for (const text of [result.stdout, result.stderr, readFileSync(report, 'utf8')]) expect(text.toLowerCase()).not.toContain(key.toLowerCase());
  });
  test('a label and value in table cells of a page are refused; in div blocks, which the importer flattens, they are reported', () => {
    const page = (body: string) => original.replace('Welcome to the fixture club.', body);
    expect(scanImport(buildPlan(page(`<table><tbody><tr><td>WiFi password</td><td>${fake}</td></tr></tbody></table>`))).length).toBe(1);
    expect(scanSource(page(`<div>WiFi password</div><div>${fake}</div>`)).length).toBe(1);
  });
  test('input that cannot be read is refused: no plan', () => {
    const out = join(directory, 'broken.json');
    for (const input of ['<rss><channel>', 'not xml at all']) expect(run(input, ['plan', '--out', out]).status).toBe(1);
    expect(existsSync(out)).toBe(false);
  });
});
