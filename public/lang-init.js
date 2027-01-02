// @ts-check
// Setzt document.documentElement.lang auf die aufgelöste Nutzer-Locale, BEVOR
// der Body geparst/gerendert wird (render-blockierend im <head>, wie theme-init.js).
//
// Warum: index.html liefert statisch lang="de" aus. Chromium-Browser (z. B. Brave)
// werten dieses Attribut beim initialen Parse aus und bieten auf nicht-deutschen
// Systemen sofort an, „aus dem Deutschen zu übersetzen" — obwohl die App bereits in
// der Nutzersprache lokalisiert ist. i18n.js korrigiert lang erst nach dem Modul-Load
// (zu spät: die Übersetzungs-Heuristik hat da bereits entschieden). Dieses synchrone
// Bootstrap setzt das Attribut rechtzeitig auf die echte Locale, sodass deklarierte
// Sprache und gerenderter Inhalt übereinstimmen.
//
// Resolve-Logik gespiegelt aus i18n.js (pickLocale/resolveLocale): bei Änderung
// dort mitziehen. Ein Import ginge nicht - das hier läuft vor jedem Modul -, und
// deshalb hält test:lang-init beide Fassungen und beide Sprachlisten aneinander:
// `fil` kam am 04.08.2026 dazu und fehlte hier bis zum 21.09.2026 (#1324), also
// bekam ein philippinisches System lang="en" auf einen Body auf Filipino.
(function() {
  var SUPPORTED = ['de', 'en', 'en-GB', 'es', 'fr', 'it', 'sv', 'el', 'ru', 'tr', 'zh', 'zh-Hant', 'ja', 'ar', 'hi', 'pt-BR', 'pt', 'uk', 'pl', 'nl', 'cs', 'vi', 'hu', 'ko', 'id', 'fa', 'fil', 'nb', 'ca'];
  var STORAGE_KEY = 'yuvomi-locale';
  // Regionen, die eine Schrift implizieren: ein Browser meldet `zh-TW`, nie
  // `zh-Hant-TW`. `CN` und `SG` fehlen bewusst - unser `zh` ist Vereinfacht.
  /** @type {Record<string, string>} */
  var REGION_SCRIPT = { TW: 'Hant', HK: 'Hant', MO: 'Hant' };
  // Sprachcodes, die eine vorhandene Locale meinen: `no` (Makrosprache) und `nn`
  // (Nynorsk, ohne eigene Datei) fallen auf `nb`, aber erst, wenn der Tag selbst
  // nichts findet - siehe LANGUAGE_ALIAS in i18n.js.
  /** @type {Record<string, string>} */
  var LANGUAGE_ALIAS = { no: 'nb', nn: 'nb' };

  /**
   * Kanonische BCP-47-Schreibweise: Sprache klein, Schrift Titlecase, Region groß.
   * @param {string} tag
   * @returns {string}
   */
  function canonicalTag(tag) {
    var teile = String(tag).split('-');
    for (var i = 0; i < teile.length; i++) {
      if (i === 0) teile[i] = teile[i].toLowerCase();
      else if (teile[i].length === 4) teile[i] = teile[i].charAt(0).toUpperCase() + teile[i].slice(1).toLowerCase();
      else if (teile[i].length === 2) teile[i] = teile[i].toUpperCase();
      else teile[i] = teile[i].toLowerCase();
    }
    return teile.join('-');
  }

  /**
   * Ein Tag als Subtag-Liste gegen SUPPORTED: vom vollen Tag abwärts, oder null.
   * @param {string[]} teile
   * @returns {string|null}
   */
  function matchTag(teile) {
    // Eine Schrift, die im Tag STEHT, schlaegt jede, die eine Region nahelegt
    // (`zh-Hans-HK` meint Vereinfacht) - siehe i18n.js#matchTag.
    var traegtSchrift = false;
    for (var k = 1; k < teile.length; k++) if (teile[k].length === 4) traegtSchrift = true;
    while (teile.length) {
      var tag = teile.join('-');
      if (SUPPORTED.indexOf(tag) !== -1) return tag;
      if (!traegtSchrift) {
        var letzter = teile[teile.length - 1];
        var schrift = Object.prototype.hasOwnProperty.call(REGION_SCRIPT, letzter) ? REGION_SCRIPT[letzter] : null;
        if (schrift && SUPPORTED.indexOf(teile[0] + '-' + schrift) !== -1) return teile[0] + '-' + schrift;
      }
      teile.pop();
    }
    return null;
  }

  /**
   * Die spezifischste unterstützte Locale: `zh-Hant-TW` > `zh-Hant` > `zh`.
   * @param {ReadonlyArray<string>} tags
   * @returns {string}
   */
  function pickLocale(tags) {
    for (var i = 0; i < tags.length; i++) {
      if (!tags[i]) continue;
      var teile = canonicalTag(tags[i]).split('-');
      var treffer = matchTag(teile.slice());
      if (treffer) return treffer;
      if (Object.prototype.hasOwnProperty.call(LANGUAGE_ALIAS, teile[0])) {
        var alias = matchTag([LANGUAGE_ALIAS[teile[0]]].concat(teile.slice(1)));
        if (alias) return alias;
      }
    }
    return 'en';
  }

  function resolve() {
    try {
      var stored = localStorage.getItem(STORAGE_KEY);
      if (stored && SUPPORTED.indexOf(stored) !== -1) return stored;
    } catch (e) { /* localStorage kann blockiert sein (Privatmodus) */ }

    return pickLocale(navigator.languages || [navigator.language || '']);
  }

  var locale = resolve();
  document.documentElement.lang = locale;
  document.documentElement.dir = (locale === 'ar' || locale === 'fa') ? 'rtl' : 'ltr';

  // Die Sprachdatei schon jetzt anfordern (Critique R19): i18n.js fragt sie erst,
  // wenn der ganze Modulgraph geladen ist, und vor ihr zeichnet nichts. NUR die
  // eigene: die deutsche Rueckfallsprache braucht die gebaute App nicht (jede
  // gebaute Datei ist vollstaendig, scripts/build/locale-files.ts).
  // `crossorigin` passt zum Modus von fetch() in i18n.js - sonst holt der
  // Browser die Datei zweimal. Die statischen Seiten (browser-too-old.html,
  // offline.html) laden die Datei nie und schalten den Hinweis mit
  // `data-no-locale-preload` am <html> ab: sonst eine verlorene Anfrage samt
  // Konsolenwarnung, offline eine scheiternde (#2651).
  try {
    if (document.documentElement.hasAttribute('data-no-locale-preload')) return;
    var hint = document.createElement('link');
    hint.rel = 'preload';
    hint.as = 'fetch';
    hint.crossOrigin = 'anonymous';
    var href = '/locales/' + locale + '.json';
    // Die Adresse, die i18n.js fragt (utils/asset-url.ts): der Build legt die
    // Versionen als JSON-Block vor dieses Skript.
    // Gesucht statt geparst: ein kaputter Block darf den Hinweis nicht kosten.
    var block = document.getElementById ? document.getElementById('yuvomi-file-versions') : null;
    var found = block && String(block.textContent).match('"' + href + '":"([A-Za-z0-9_-]{12})"');
    hint.href = found ? href + '?v=' + found[1] : href;
    document.head.appendChild(hint);
  } catch (e) { /* nur ein Hinweis: i18n.js laedt die Datei ohnehin */ }
})();
