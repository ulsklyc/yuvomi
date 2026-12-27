/**
 * Modul: Kontakt-Grenzen (public/shared/contact-limits.ts)
 * Zweck: Wie lang eine Telefonnummer eines Kontakts sein darf - EINE Zahl fuer
 *        das Einzelfeld `phone`, die Liste `phones[]` und das Eingabefeld des
 *        Formulars - und die Grenzen der Listen `phones[]` und `emails[]`, an
 *        denen der Server den ganzen Kontakt abweist (der vCard-Import haelt
 *        sie vorher ein).
 * Abhaengigkeiten: keine (isomorph: Frontend und Server teilen dieses Modul,
 *        siehe Allowlist in test/test-layer-boundary.js)
 *
 * Hintergrund (#1909): Das Formular schickt die erste Nummer doppelt, als
 * `phone` und als ersten Eintrag von `phones`. Das Einzelfeld liess 100 Zeichen
 * zu, die Liste 50: eine Nummer mit 101 Zeichen hiess "hoechstens 100", nach
 * dem Kuerzen auf 60 "hoechstens 50".
 */

/** Hoechstlaenge einer Telefonnummer (Zeichen), Einzelfeld wie Listeneintrag. */
export const CONTACT_PHONE_MAX_LENGTH = 100;

/** Hoechstlaenge einer E-Mail-Adresse in `emails[]` (Zeichen). */
export const CONTACT_EMAIL_MAX_LENGTH = 255;

/** Hoechstlaenge der Einzelfelder `email` und `name` (Zeichen); enger als die Liste. */
export const CONTACT_FIELD_MAX_LENGTH = 200;

/** Die Form, die eine E-Mail-Adresse in `emails[]` haben muss. */
export const CONTACT_EMAIL_PATTERN = /^.+@.+$/;

/** Hoechstens so viele Eintraege je Liste eines Kontakts. */
export const CONTACT_LIST_MAX_ENTRIES = 20;

/** Hoechstlaenge der Bezeichnung eines Listeneintrags (Zeichen). */
export const CONTACT_LABEL_MAX_LENGTH = 50;
