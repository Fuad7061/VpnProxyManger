// Đa ngôn ngữ: bảng chữ theo khoá cho 10 ngôn ngữ. Thiếu khoá thì lấy tiếng Anh, rồi đến chính khoá.
import vi from './locales/vi.js';
import en from './locales/en.js';
import zh_CN from './locales/zh_CN.js';
import ja from './locales/ja.js';
import ko from './locales/ko.js';
import es from './locales/es.js';
import pt_BR from './locales/pt_BR.js';
import ru from './locales/ru.js';
import fr from './locales/fr.js';
import id from './locales/id.js';

const TABLES = { vi, en, zh_CN, ja, ko, es, pt_BR, ru, fr, id };

export const LANGUAGES = [
  { code: 'vi', bcp47: 'vi', name: 'Tiếng Việt' },
  { code: 'en', bcp47: 'en', name: 'English' },
  { code: 'zh_CN', bcp47: 'zh-CN', name: '简体中文' },
  { code: 'ja', bcp47: 'ja', name: '日本語' },
  { code: 'ko', bcp47: 'ko', name: '한국어' },
  { code: 'es', bcp47: 'es', name: 'Español' },
  { code: 'pt_BR', bcp47: 'pt-BR', name: 'Português (Brasil)' },
  { code: 'ru', bcp47: 'ru', name: 'Русский' },
  { code: 'fr', bcp47: 'fr', name: 'Français' },
  { code: 'id', bcp47: 'id', name: 'Bahasa Indonesia' },
];

let current = 'en';

export function lang() {
  return current;
}

export function bcp47() {
  return LANGUAGES.find((l) => l.code === current)?.bcp47 ?? 'en';
}

/** Chữ theo khoá. {ten} trong câu được thay bằng vars.ten. */
// Dạng số ít (khoá `<khoá>.one`) cho ngôn ngữ có số nhiều; các ngôn ngữ khác dùng một dạng.
const SINGULAR = {
  en: (n) => n === 1,
  es: (n) => n === 1,
  fr: (n) => n === 0 || n === 1,
  pt_BR: (n) => n === 0 || n === 1,
};

export function t(key, vars = {}) {
  const count = vars.n ?? vars.count ?? vars.total;
  const one = typeof count === 'number' && SINGULAR[current]?.(count) ? TABLES[current]?.[`${key}.one`] : undefined;
  const text = one ?? TABLES[current]?.[key] ?? en[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (all, name) => (name in vars ? String(vars[name]) : all));
}

/** Đổi chữ cho mọi phần tử viết sẵn trong HTML (data-i18n, data-i18n-aria, data-i18n-ph). */
export function applyStatic(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((node) => { node.textContent = t(node.dataset.i18n); });
  root.querySelectorAll('[data-i18n-aria]').forEach((node) => node.setAttribute('aria-label', t(node.dataset.i18nAria)));
  root.querySelectorAll('[data-i18n-ph]').forEach((node) => node.setAttribute('placeholder', t(node.dataset.i18nPh)));
}

export function setLang(code) {
  current = TABLES[code] ? code : 'en';
  document.documentElement.lang = bcp47();
  applyStatic();
}
