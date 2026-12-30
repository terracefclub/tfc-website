// The whole export, including what the planner does not import (other post meta, comments, skipped records). Findings here
// are reported, not refused: none of it reaches the CMS except through the plan, which is checked on its own.
import { XmlElement } from '@rgrove/parse-xml';
import { loadWxr } from '../wxr-preflight';
import { rowRule, scanValue, type Finding } from './credential-scan';
import { hashOf } from './plan-schema';

export function scanSource(xml: string): Finding[] {
  const { root, rawItems } = loadWxr(xml);
  const ordinals = new Map(rawItems.map((item, index) => [item, index + 1]));
  const found: Finding[] = [];
  const visit = (node: XmlElement, place: string) => {
    const here = ordinals.has(node) ? `source item ${ordinals.get(node)}` : place;
    const elements = node.children.filter((child): child is XmlElement => child instanceof XmlElement);
    const local = (name: string) => elements.find(child => child.name.split(':').at(-1) === name)?.text.trim();
    const key = local('meta_key'), value = local('meta_value');
    const row = key !== undefined && value !== undefined ? rowRule(key, value) : null;
    if (row) found.push({ place: `${here} meta_value`, rule: row, id: hashOf(value).slice(0, 16) });
    found.push(...scanValue(Object.values(node.attributes), `${here} <${node.name}> attribute`));
    // An element's own text: everything inside it that is not a child element.
    if (!elements.length) found.push(...scanValue(node.text, `${here} <${node.name}>`));
    else found.push(...scanValue(node.children.filter(child => !(child instanceof XmlElement) && 'text' in child).map(child => (child as { text: string }).text).join('').trim(), `${here} <${node.name}>`));
    for (const child of elements) visit(child, here);
  };
  visit(root, 'source channel');
  return found;
}
