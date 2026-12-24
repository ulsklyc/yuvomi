/**
 * Modul: ntfy Notification Provider
 * Zweck: Yuvomi Reminder-Payloads an ntfy Topics senden.
 */

import { guardedFetch } from './guarded-fetch.js';
import { NotificationProviderError } from './provider-error.js';

function httpError(status) {
  if (status === 401 || status === 403) return new NotificationProviderError('ntfy authentication failed.');
  if (status === 404) return new NotificationProviderError('ntfy topic or endpoint was not found.');
  return new NotificationProviderError(`ntfy returned HTTP ${status}`);
}

function basicAuth(username, password) {
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
}

// Bytes je encoded-word: `=?UTF-8?B?` + 60 Zeichen Base64 + `?=` bleibt unter den 75
// Zeichen, die RFC 2047 erlaubt.
const ENCODED_WORD_BYTES = 45;

/**
 * Ein Text als HTTP-Header. Der Titel ist der uebersetzte Modulname, und node:http
 * wirft bei Zeichen jenseits von Latin-1 ("Календарь"); Umlaute schickte es als
 * Latin-1-Byte statt als UTF-8. ntfy liest Titel in RFC-2047-Form seit 2.4.0
 * (docs.ntfy.sh/publish, "Message title"). Reines ASCII bleibt, wie es ist.
 * @param {unknown} value
 */
function headerText(value) {
  const text = String(value ?? '');
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  const words = [];
  let word = '';
  // Nach Codepunkten: jedes encoded-word muss fuer sich gueltiges UTF-8 sein.
  for (const char of text) {
    if (Buffer.byteLength(word + char) > ENCODED_WORD_BYTES) {
      words.push(word);
      word = '';
    }
    word += char;
  }
  words.push(word);
  return words.map((part) => `=?UTF-8?B?${Buffer.from(part).toString('base64')}?=`).join(' ');
}

export const ntfyProvider = {
  id: 'ntfy',

  async send({ channel, payload, fetchImpl = guardedFetch, signal } = {}) {
    const baseUrl = String(channel?.config?.baseUrl ?? '').replace(/\/+$/, '');
    const topic = encodeURIComponent(String(channel?.config?.topic ?? '').replace(/^\/+/, ''));
    const headers = {
      Title: headerText(payload.title),
      Priority: String(channel?.config?.priority ?? 'default'),
    };
    if (payload.url) headers.Click = payload.url;

    const authType = channel?.config?.authType ?? 'none';
    if (authType === 'token' && channel?.secrets?.token) {
      headers.Authorization = `Bearer ${channel.secrets.token}`;
    } else if (authType === 'basic' && channel?.secrets?.username) {
      headers.Authorization = basicAuth(channel.secrets.username, channel.secrets.password ?? '');
    }

    const response = await fetchImpl(`${baseUrl}/${topic}`, {
      method: 'POST',
      headers,
      body: payload.body,
      signal,
    });
    if (!response.ok) throw httpError(response.status);
    return { ok: true, status: response.status };
  },
};

export default ntfyProvider;
