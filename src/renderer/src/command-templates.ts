export interface Template { name: string; body: string; icon: string; color: string }
export const templateKey = 'nohop.templates.v1';
export const icons = ['★', '▶', '⌘', '↗', '◆', '⚡'];
export const safeDraft = (text: string) => !!text.trim() && !/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(text);
const param = /\{\{([^{}\n]{1,36})\}\}/g;
export function fields(text: string) {
  return [...new Set(Array.from(text.matchAll(param), match => match[1]))];
}
export function fillTemplate(text: string, values: Map<string, string>) {
  return text.replace(param, (match, key) => values.get(key) ?? match);
}
export function readTemplates(): Template[] {
  try {
    const list = JSON.parse(localStorage.getItem(templateKey) || '[]');
    if (Array.isArray(list)) return list.filter(t => t && typeof t.name === 'string' && typeof t.body === 'string' &&
      safeDraft(t.body) && icons.includes(t.icon) && /^#[0-9a-f]{6}$/i.test(t.color));
  } catch { /* Storage disabled */ }
  return [];
}
