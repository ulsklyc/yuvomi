/**
 * Module: test helper - how many characters a closed select shows on a phone
 * Purpose: the one measure for the short labels of the settings (#2151, #2166).
 *
 * The budget is a measurement, not a wish: at 390 px the capped select (50cqi = 179 px) has
 * 145 px of text. Measured in Chrome over all 26 languages, 2839 names of regions and
 * languages before and after #2151: in Latin script nothing up to 18 characters was cut
 * ("Švýcarsko (němčina)", 19, was), in Cyrillic and Greek up to 16 ("Саудовская Аравия", 17),
 * in Arabic and Devanagari up to 22. In Japanese, Chinese and Korean a wide character counts
 * whole and a Latin one half - "カナダ（フランス語）" (10) was cut, "フィリピン（FIL）" (8.5) not.
 * No cut name slips through these limits; some that would fit exceed them and so carry a
 * short form too ("Тринідад").
 */

const WIDE_CHAR = /[ᄀ-ᇿ⺀-鿿가-힯豈-﫿＀-￯]/;

/** @param {string} text */
export function selectBudget(text) {
  if (WIDE_CHAR.test(text)) return 8.5;
  if (/\p{Script=Cyrillic}|\p{Script=Greek}/u.test(text)) return 16;
  if (/\p{Script=Arabic}|\p{Script=Devanagari}/u.test(text)) return 22;
  return 18;
}

/** @param {string} text */
export function selectUnits(text) {
  if (!WIDE_CHAR.test(text)) return [...text].length;
  return [...text].reduce((sum, c) => sum + (WIDE_CHAR.test(c) ? 1 : 0.5), 0);
}
