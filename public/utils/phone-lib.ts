/**
 * Module: the phone number library, one lazy chunk (#3604)
 * Purpose: the only place in the browser code that imports libphonenumber-js. utils/phone.ts loads
 *          this module on first use, so the library and its metadata stay out of the start. Same
 *          package and version as the server (server/utils/phone.js).
 * Dependencies: libphonenumber-js (core without metadata, plus the `min` metadata set)
 */
import { AsYouType, isPossiblePhoneNumber, parsePhoneNumberFromString } from 'libphonenumber-js/core';
import metadata from 'libphonenumber-js/metadata.min.json';
import type { PhoneLib } from './phone.ts';

// The package types the country as its own union and demands one; at run time it takes any string
// and none at all, which is how utils/phone.ts calls it.
export const phoneLib: PhoneLib = {
  parse: parsePhoneNumberFromString as PhoneLib['parse'],
  AsYouType,
  isPossible: isPossiblePhoneNumber as PhoneLib['isPossible'],
  metadata,
};
