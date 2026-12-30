// Credential scan for the WordPress import, shared by the planner and the applier. Pure and dependency-free like plan-schema.
// Findings name a place and a rule, never the text. The rules follow Womb's tools/windmill-import-plan.py; what they miss is in
// docs/wordpress-import.md ("Credential scan"). Anything that throws here stops the command before a write.
import { hashOf } from './plan-schema';
import { decodeEntities } from './sanitize';

export type Finding = { place: string; rule: string; id: string };

// `pass` and `secret` must not be the start of another word (Passes, passed, secretary) or the end of one (Compass).
const barePass = '(?<!com|sur|by|tres|under|over|en)pass(?![a-z])';
const secretWord = 'secret(?!ar|ive|ion|ly)';
const words = `(?:pass(?:word|wd|code|phrase|key)|${barePass}|pwd|${secretWord}|token|api[ _-]?key|access[ _-]?key|private[ _-]?key|credentials?)`;
// In a sentence `pass`, `secret` and `credential` alone are ordinary club English, so prose needs a narrower word.
const proseWords = '(?:pass(?:word|wd|code|phrase)|pwd|token|api[ _-]?key|access[ _-]?key|private[ _-]?key)';
const named = "value given to a credential's name";
// What wp-config.php and PHP's serialize() (options and post meta) put under a credential's name.
const constant = (name: string) => `\\bdefine\\s{0,9}\\(\\s{0,40}["'](?:${name})["']\\s{0,40},\\s{0,40}(?:'((?:[^'\\\\\\n]|\\\\.){4,400})'|"((?:[^"\\\\\\n]|\\\\.){4,400})")`;
const serialized = (name: string) => `s:\\d{1,7}:\\\\{0,3}"[\\w\\\\*.: -]{0,60}?(?:${name})[\\w\\\\*.: -]{0,60}?\\\\{0,3}";s:\\d{1,7}:\\\\{0,3}"((?:(?!\\\\{0,3}";)[^\\n]){4,400})`;
const sure = `(?<!com)pass(?!ion|enger|ed|es|over)|pwd|${secretWord}|token|credential|salt|(?:api|auth|private|access|client|licen[cs]e|nonce|logged_in)[_-]?key`;

// Each rule's last group that matched, if it has groups, is the suspected value. Every repetition is bounded.
// `mixed`: any other "..._key" holds a credential only where the value has both letters and digits.
type Rule = { rule: string; pattern: RegExp; mixed?: true; sentence?: true };
const rules: Rule[] = [
  { rule: 'private key', pattern: /PRIVATE KEY-----/g },
  { rule: 'known token format', pattern: /\b(?:xox[a-z]-|gh[pousr]_|github_pat_|glpat-|sk[-_]|rk_(?:live|test)_|whsec_|AKIA|AIza|eyJ)[\w-]{8}|hooks\.slack\.com\/services\/\w/g },
  { rule: 'known token format', pattern: /\bSG\.[\w-]{16,80}\.[\w-]{16,80}|\b[0-9a-f]{32}-us\d{1,2}\b/g },
  { rule: 'wp-config constant', pattern: new RegExp(constant(`\\w{0,60}(?:${sure})\\w{0,20}`), 'gi') },
  { rule: 'serialized PHP value', pattern: new RegExp(serialized(sure), 'gi') },
  { rule: 'wp-config constant', mixed: true, pattern: new RegExp(constant('\\w{0,60}_KEY'), 'gi') },
  { rule: 'serialized PHP value', mixed: true, pattern: new RegExp(serialized('[_-]key'), 'gi') },
  { rule: named, pattern: new RegExp(`${words}\\w{0,40}["'\\]]{0,3}\\s{0,20}(?:=>|=|:|,)\\s{0,20}(?:base64_decode|(?:base64\\.)?b64decode|atob|Buffer\\.from)\\s{0,9}\\(\\s{0,9}b?["'\`]([^"'\`\\n]{4,400})`, 'gi') },
  { rule: 'authorization header', pattern: /\b(?:Bearer|Basic)\s{1,9}(?=[\w.~+/=-]{0,400}\d)(?=[\d./-]{0,400}[A-Za-z_~+=])[\w.~+/=-]{8}/g },
  { rule: 'password on a command line', pattern: /(?:\s-u|--user)[ =]["']?[^\s:"'${]{1,99}:([^\s"'${]{4,400})/g },
  { rule: 'password on a command line', pattern: new RegExp(`--${words}[ =]["']?([^\\s"'$({-][^\\s"']{5,400})`, 'gi') },
  { rule: named, pattern: new RegExp(`${words}\\w{0,40}["'\\]]{0,3}\\s{0,20}(?::\\s{0,9}\\w{1,40}\\s{0,9})?(?:=>|:=|[=!]=|=|:|,)=?\\s{0,20}[a-z]?["'\`]([^"'\`\\n]{6,400})["'\`]`, 'gi') },
  { rule: named, pattern: new RegExp(`${words}\\w{0,40}\\s{0,9}(?:=|:)\\s{0,9}((?=[^\\s"'\`]{0,400}\\d)[^\\s"'\`$(){}\\[\\].,;]{6,400})`, 'gi') },
  // "password is X", "passwords are X", "password for the wifi is currently X", "password - X".
  { rule: 'credential in a sentence', sentence: true, pattern: new RegExp(`\\b${proseWords}s?\\b(?:[^\\S\\n]{1,9}(?:for|to|on|of)(?:[^\\S\\n]{1,9}[\\w'-]{1,30}){1,4}?)?(?:[^\\S\\n]{0,9}(?:\\bis\\b|\\bwas\\b|\\bare\\b|:|->)|[^\\S\\n]{1,9}[-\u2013\u2014](?=[^\\S\\n]))(?:[^\\S\\n]{1,9}(?:currently|now|still)(?=[^\\S\\n]))?[^\\S\\n]{0,9}["'\`]?([^\\s"'\`(){}\\[\\],;]{6,400})`, 'gi') },
];
const ordinary = /^(?:(?:required|missing|invalid|needed|stored|expired|optional|passed|string|number|boolean|unknown|undefined|bearer|basic|always|never|checked|correct|wrong|loaded|created|changed|rotated|entered|given|taken|provided|configured|encrypted|enabled|disabled|true|false|hidden|redacted|example|different|available|posted|listed|shared|unchanged|currently|emailed|sent|distributed|printed|announced|texted|username|user|email|login|https?:\/\/[^\s@?]*|[fu]\/[\w-]+\/[\w./ -]+|\$(?:var|res):.*)[.!?]?)$/i;
const placeholder = /^(?:\$?\{.*\}|<.*>|\*+|\.+|x+)$/i;
const secretName = new RegExp(sure, 'i');
const keyName = /[_-]key$/i;
const pairs: Record<string, string> = { name: 'value', key: 'value', header: 'value', meta_key: 'meta_value', option_name: 'option_value' };

/** Not a word this tool knows, a reference, or the name of a credential (`new_password`, `HOSTED_API_TOKEN`). */
function suspicious(value: string): boolean {
  const name = new RegExp(words, 'i').test(value) && /^(?:\$?[a-z_-]+|\$?[A-Z_]+|[a-z]+(?:[A-Z][a-z]+)+)$/.test(value);
  return !ordinary.test(value) && !name && !placeholder.test(value);
}
const lettersAndDigits = (value: string) => /\d/.test(value) && /[A-Za-z]/.test(value);

/** The text a run of base64 wraps, or null if it is not text. */
function decoded(run: string): string | null {
  const bare = run.replace(/=+$/, '');
  if (bare.length % 4 === 1) return null;
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(bare, 'base64')); } catch { return null; }
  // PHP separates the parts of a serialized object's names with NUL.
  text = text.replace(/[\0\f\ufeff\xa0]/g, ' ');
  return /[\p{Cc}\p{Cn}\p{Co}]/u.test(text.replace(/[\n\r\t]/g, '')) ? null : text;
}

function ruleOfLine(line: string, wraps: number): string | null {
  for (const { rule, pattern, mixed, sentence } of rules) {
    for (const match of line.matchAll(pattern)) {
      if (match.length === 1) return rule;
      const value = match.slice(1).filter(group => group !== undefined).pop()!;
      if (mixed && !lettersAndDigits(value)) continue;
      // "The password is available from the steward" goes on; "the password is sunshine." ends.
      const bare = sentence ? value.replace(/[.!?:]+$/, '') : value;
      const ended = /[.!?]$/.test(value) || !value.endsWith(':') && /^["'`]?\s*(?:[.!?)]|$)/.test(line.slice(match.index + match[0].length));
      if (sentence && /^[A-Za-z]+$/.test(bare) && !ended) continue;
      // Drink and raffle tokens are club English; a real one has digits.
      if (sentence && /^token/i.test(match[0]) && !/\d/.test(bare)) continue;
      if (suspicious(bare)) return rule;
    }
  }
  for (const match of line.matchAll(/:\/\/([^\s@"'`]{1,400})@/g)) {
    const [, ...rest] = match[1].replace(/\$?\{[^}]*\}|\$\w+|%s/g, '').split(':');
    const password = rest.join(':');
    if (password && !/^\d+\//.test(password)) return 'address with a password';
  }
  // A WordPress application password as shown: six groups of four, mixed as six words are not. Looked ahead: try every word.
  for (const match of line.matchAll(/(?<![\w-])(?=([A-Za-z0-9]{4}(?: [A-Za-z0-9]{4}){5})(?![\w-]))/g)) {
    if (match[1].split(' ').filter(group => /[a-z][A-Z]|[A-Za-z]\d|\d[A-Za-z]/.test(group)).length >= 3) return 'application password';
  }
  if (wraps) {
    for (const [run] of line.matchAll(/[A-Za-z0-9+/_-]{16,}={0,2}/g)) {
      const inner = decoded(run);
      if (inner && ruleOfText(inner, wraps - 1)) return 'credential wrapped in base64';
    }
  }
  return null;
}

/** The first rule that fits some line of `text`, or null. Base64 is unwrapped at most twice. */
function ruleOfText(text: string, wraps = 2): string | null {
  for (const line of text.split(/\r\n|\r|\n/)) {
    const found = ruleOfLine(line, wraps);
    if (found) return found;
  }
  return null;
}

// A label in one cell or block and its value in the next read as "label: value".
const nextCell = /(?::\s{0,20})?(?:<\/(?:p|span|strong|b|em)>\s{0,20}){0,4}<\/(?:td|th|div|dt|h[1-6])>\s{0,20}(?:<(?:td|div|dd|p|span|strong|b|em)\b[^<>]{0,200}>\s{0,20}){1,4}/gi;
// Tags out, other block ends as line breaks. Unlike htmlToText it stays linear on a long run of unclosed "<".
const readable = (html: string) => decodeEntities(html.replace(nextCell, ': ')
  .replace(/<(?:br|\/p|\/h[1-6]|\/li|\/tr|\/td|\/th|\/div|\/dt|\/dd|\/blockquote|\/figure|\/pre)\s*\/?>/gi, '\n').replace(/<[^<>]*>/g, ''));

// In the stored markup a tag is not part of a word ("required.</p>"): one without attributes goes, others are set apart.
const spaced = (html: string) => html.replace(/<\/?[a-zA-Z][a-zA-Z0-9]{0,9}\s{0,9}\/?>/g, ' ').replace(/<(?=\/?[a-zA-Z])/g, ' <');

/** As stored and, for markup or entities, as a reader sees it; the block editor's curly quotes count as quotes. */
export function credentialRule(text: string): string | null {
  const plain = (value: string) => value.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\xa0/g, ' ');
  return ruleOfText(plain(spaced(text))) ?? (/[<&]/.test(text) ? ruleOfText(plain(readable(text))) : null);
}

/** A name/value row (an option, a post meta entry, a header): the name decides about the value beside it. */
export function rowRule(name: string, value: string): string | null {
  if (value.length < 4 || !suspicious(value)) return null;
  return secretName.test(name) || keyName.test(name) && lettersAndDigits(value) ? "row under a credential's name" : null;
}

/** Every suspected credential in a JSON value. `id` is bound to the text, so accepting it does not cover a changed one. */
export function scanValue(value: unknown, place: string): Finding[] {
  if (typeof value === 'string') {
    const rule = credentialRule(value);
    return rule ? [{ place, rule, id: hashOf(value).slice(0, 16) }] : [];
  }
  if (Array.isArray(value)) return value.flatMap((item, index) => scanValue(item, `${place}[${index}]`));
  if (!value || typeof value !== 'object') return [];
  const record = value as Record<string, unknown>;
  const rows = Object.entries(pairs).flatMap(([name, beside]) => {
    const label = record[name], held = record[beside];
    const rule = typeof label === 'string' && typeof held === 'string' && !credentialRule(held) ? rowRule(label, held) : null;
    return rule ? [{ place: `${place}.${beside}`, rule, id: hashOf(held).slice(0, 16) }] : [];
  });
  // A field's name is searched too, and is not repeated in the place.
  return [...rows, ...Object.entries(record).flatMap(([key, item], index) =>
    credentialRule(key) ? [{ place: `${place} name of field ${index + 1}`, rule: credentialRule(key)!, id: hashOf(key).slice(0, 16) }] : scanValue(item, `${place}.${key}`))];
}

/** Everything of a plan (and a menus settings file) that the applier can write to the CMS. */
export function scanImport(plan: { docs: { ordinal: number; collection: string; data: Record<string, unknown> }[]; redirects: { ordinal: number; sourcePath: string; destination: string }[] }, menus?: unknown): Finding[] {
  return [
    ...plan.docs.flatMap(doc => scanValue(doc.data, `${doc.collection} item ${doc.ordinal}`)),
    ...plan.redirects.flatMap(item => scanValue({ sourcePath: item.sourcePath, destination: item.destination }, `redirect item ${item.ordinal}`)),
    ...scanValue(menus ?? null, 'menus'),
  ];
}

const idList = /^[0-9a-f]{16}(?:,[0-9a-f]{16})*$/;
export function parseAccepted(value: string | undefined): Set<string> | null {
  if (value === undefined) return new Set();
  return idList.test(value) ? new Set(value.split(',')) : null;
}

export const describeFindings = (findings: Finding[]) => findings.map(item => `  ${item.place}: ${item.rule} [${item.id}]`).join('\n');

export class CredentialRefused extends Error {
  constructor(findings: Finding[]) {
    super(`Refused: ${findings.length} suspected credential(s) in what would be imported. Nothing was written.\n${describeFindings(findings)}\nRemove each at its source and change it, then export and plan again; for a false alarm see "Credential scan" in docs/wordpress-import.md.`);
  }
}
export function refuseCredentials(findings: Finding[], accepted: ReadonlySet<string>): void {
  const open = findings.filter(item => !accepted.has(item.id));
  if (open.length) throw new CredentialRefused(open);
}
