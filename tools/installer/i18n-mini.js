/**
 * i18n-mini - schlanke Internationalisierung für den Yuvomi-Installer.
 * Spiegelt die Locale-Auflösung der App (public/i18n.js:26-34) wider, ohne
 * deren Abhängigkeiten. Keine externen Libs, reine Fetch-/DOM-/Intl-APIs.
 *
 * de ist die Referenzlocale, en der Fallback für fehlende Schlüssel.
 */

export const SUPPORTED_LOCALES = ['de', 'en', 'en-GB', 'es', 'fr', 'it', 'sv', 'el', 'ru', 'tr', 'zh', 'zh-Hant', 'ja', 'ar', 'hi', 'pt-BR', 'pt', 'uk', 'pl', 'nl', 'cs', 'vi', 'hu', 'ko', 'id', 'fa', 'fil', 'nb', 'ca'];
const FALLBACK_LOCALE = 'en';
const RTL_LOCALES = ['ar', 'fa'];
const STORAGE_KEY = 'yuvomi-installer-locale';

let translations = {};
let fallbackTranslations = {};
let activeLocale = FALLBACK_LOCALE;

/** Gemerkte Wahl aus localStorage lesen (falls gültig). */
function storedLocale() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v && SUPPORTED_LOCALES.includes(v) ? v : null;
  } catch { return null; }
}

// Sprachcodes, die eine vorhandene Locale meinen: ein norwegischer Browser meldet
// oft `no` (Makrosprache) statt `nb`, und `nn` (Nynorsk) hat keine eigene Datei.
// Rueckfall, kein Ersatz - siehe LANGUAGE_ALIAS in public/i18n.js.
const LANGUAGE_ALIAS = { no: 'nb', nn: 'nb' };

/**
 * Gemerkte Wahl > Browsersprache > Englisch, wie resolveLocale() in
 * public/i18n.js. Je Tag erst Sprache mit Region (pt-BR), dann die
 * Basissprache - bis #1437 zaehlte nur der Teil vor dem ersten Bindestrich,
 * und ein brasilianischer Browser bekam `pt`.
 */
export function resolveLocale(languages = navigator.languages || [navigator.language]) {
  const stored = storedLocale();
  if (stored) return stored;
  for (const tag of languages) {
    const [rawLang = '', ...subtags] = (tag || '').split('-');
    const lang = rawLang.toLowerCase();
    // Ein Ein-Buchstaben-Subtag beginnt eine Erweiterung: in `zh-CN-u-nu-hant`
    // ist `hant` kein Schrift-Subtag, und die App liest dort ebenfalls nichts.
    const ende = subtags.findIndex((teil) => teil.length === 1);
    const rest = ende < 0 ? subtags : subtags.slice(0, ende);
    const region = rest.find((teil) => teil.length === 2) || '';
    const script = rest.find((teil) => teil.length === 4) || '';
    const hit = matchLanguage(lang, region, script);
    if (hit) return hit;
    if (Object.prototype.hasOwnProperty.call(LANGUAGE_ALIAS, lang)) {
      const alias = matchLanguage(LANGUAGE_ALIAS[lang], region, script);
      if (alias) return alias;
    }
  }
  return FALLBACK_LOCALE;
}

// Regionen, die eine Schrift implizieren - siehe REGION_SCRIPT in public/i18n.js.
const REGION_SCRIPT = { TW: 'Hant', HK: 'Hant', MO: 'Hant' };

/**
 * Sprache mit Region, sonst Sprache mit Schrift, sonst die Basissprache, sonst
 * null. Eine ausdrueckliche Schrift (`zh-Hans-HK`) schlaegt die, die eine
 * Region nur nahelegt.
 */
function matchLanguage(lang, region, script) {
  const full = `${lang}-${region.toUpperCase()}`;
  if (region && SUPPORTED_LOCALES.includes(full)) return full;
  const upper = region.toUpperCase();
  const schrift = script
    ? script[0].toUpperCase() + script.slice(1).toLowerCase()
    : (Object.prototype.hasOwnProperty.call(REGION_SCRIPT, upper) ? REGION_SCRIPT[upper] : '');
  if (schrift && SUPPORTED_LOCALES.includes(`${lang}-${schrift}`)) return `${lang}-${schrift}`;
  return SUPPORTED_LOCALES.includes(lang) ? lang : null;
}

async function loadLocale(locale) {
  const resp = await fetch(`/locales/${locale}.json`);
  if (!resp.ok) throw new Error(`Failed to load locale: ${locale}`);
  return resp.json();
}

/**
 * Einmal beim Laden des Installers aufrufen. Setzt lang/dir am <html>.
 *
 * Fallback und Ziel-Locale laden PARALLEL. Bis 2026-10-29 wartete die
 * Ziel-Locale auf en: zwei Roundtrips hintereinander, gemessen ~440 ms mehr
 * bis zum lokalisierten Titel bei Fast 4G (Critique 2026-10-29).
 */
export async function initInstallerI18n() {
  activeLocale = resolveLocale();
  const [fallback, target] = await Promise.all([
    loadLocale(FALLBACK_LOCALE).catch(() => ({})),
    activeLocale === FALLBACK_LOCALE ? null : loadLocale(activeLocale).catch(() => null),
  ]);
  fallbackTranslations = fallback;
  if (activeLocale === FALLBACK_LOCALE) {
    translations = fallbackTranslations;
  } else if (target) {
    translations = target;
  } else {
    translations = fallbackTranslations;
    activeLocale = FALLBACK_LOCALE;
  }
  document.documentElement.lang = activeLocale;
  document.documentElement.dir = RTL_LOCALES.includes(activeLocale) ? 'rtl' : 'ltr';
  return activeLocale;
}

export function getLocale() {
  return activeLocale;
}

/**
 * Sprache zur Laufzeit wechseln (Sprachumschalter). Lädt die Ziel-Locale,
 * merkt die Wahl in localStorage und aktualisiert lang/dir am <html>.
 * Der Aufrufer muss danach die Übersetzungen neu anwenden (applyTranslations).
 */
export async function setLocale(locale) {
  if (!SUPPORTED_LOCALES.includes(locale)) return activeLocale;
  if (locale === FALLBACK_LOCALE) {
    translations = fallbackTranslations;
  } else {
    try {
      translations = await loadLocale(locale);
    } catch {
      translations = fallbackTranslations;
      locale = FALLBACK_LOCALE;
    }
  }
  activeLocale = locale;
  try { localStorage.setItem(STORAGE_KEY, locale); } catch { /* ignore */ }
  document.documentElement.lang = activeLocale;
  document.documentElement.dir = RTL_LOCALES.includes(activeLocale) ? 'rtl' : 'ltr';
  return activeLocale;
}

/** Dot-Notation in verschachteltem Objekt auflösen. */
function resolve(obj, key) {
  return key.split('.').reduce((o, k) => (o != null ? o[k] : undefined), obj);
}

/** Übersetzung mit {{platzhalter}}-Ersetzung; Fallback en > Schlüssel selbst. */
export function t(key, params = {}) {
  let str = resolve(translations, key) ?? resolve(fallbackTranslations, key) ?? key;
  for (const [k, v] of Object.entries(params)) {
    str = str.replaceAll(`{{${k}}}`, String(v));
  }
  return str;
}

/**
 * Setzt textContent für [data-i18n] und placeholder für [data-i18n-ph].
 * Reine DOM-API, kein innerHTML.
 */
export function applyTranslations(root = document) {
  root.querySelectorAll('[data-i18n]').forEach(el => {
    el.textContent = t(el.dataset.i18n);
  });
  root.querySelectorAll('[data-i18n-ph]').forEach(el => {
    el.placeholder = t(el.dataset.i18nPh);
  });
}

/**
 * Baut einen Text mit eingebetteten Knoten (Links, <code>) aus einer
 * Übersetzung mit {{slot}}-Platzhaltern - ohne innerHTML, nur Text-/Elementknoten.
 * `slots` bildet Platzhaltername → vorbereiteten DOM-Knoten ab.
 */
export function applyRich(el, key, slots = {}) {
  const str = t(key);
  const frag = document.createDocumentFragment();
  const re = /\{\{(\w+)\}\}/g;
  let last = 0;
  let m;
  while ((m = re.exec(str)) !== null) {
    if (m.index > last) frag.appendChild(document.createTextNode(str.slice(last, m.index)));
    const slot = slots[m[1]];
    // Strings als Textknoten annehmen: appendChild wirft sonst, und ein Aufrufer
    // mischt fast zwangsläufig beides („{{list}} fehlt, {{link}} hilft").
    if (slot != null) frag.appendChild(typeof slot === 'string' ? document.createTextNode(slot) : slot);
    last = re.lastIndex;
  }
  if (last < str.length) frag.appendChild(document.createTextNode(str.slice(last)));
  el.replaceChildren(frag);
}
