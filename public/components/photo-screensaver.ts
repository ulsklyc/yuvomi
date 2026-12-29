import { api } from '/api.js';
import { formatTime } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import {
  isScreensaverClockOn,
  isScreensaverCoverOn,
  isScreensaverNightOnly,
  syncScreensaverIdleFromStorage,
} from '/utils/screensaver-idle.ts';
import { ensureStyle } from '/utils/component-style.ts';
import { isNightHours } from '/utils/night-hours.ts';

// Not linked in index.html (Critique R19): the screensaver is the last thing a
// start needs. It loads with the first start, alongside the photo request, and
// the overlay is only built once the sheet is there.
const STYLE = '/styles/screensaver.css';

// Read on every arming, not once at load: the delay is a per-device choice
// (utils/screensaver-idle.ts, #885) that theme-init.js applies before this
// module loads and the appearance settings change while the page is open.
// 0 is "never" (#2590): no idle timer at all.
function idleMs(): number {
  if (document.documentElement.dataset.screensaverIdle === '0') return 0;
  return Math.max(30, Number.parseInt(document.documentElement.dataset.screensaverIdle || '300', 10) || 300) * 1000;
}
const SLIDE_MS = 20_000;
// A small batch goes round until this many slides (ten minutes) have passed: for an album, one
// request here can be many requests to Immich, and one of five photos would ask every 100 seconds.
const SLIDES_PER_BATCH = 30;
// This many photos in a row that cannot be loaded take the screensaver down.
const MAX_FAILED_PHOTOS = 3;

type Timer = ReturnType<typeof setTimeout> | undefined;
type Photo = { id: string; takenAt?: string | null; takenOn?: string | null; city?: string | null; country?: string | null };

let idleTimer: Timer;
let slideTimer: Timer;
let clockTimer: Timer;
let overlay: HTMLDivElement | undefined;
let run = 0;
// When the last counted pointermove was; see the listener and preview().
let lastMove = 0;
// THE PRESS THAT ENDED THE SCREENSAVER, until the next one begins. Its pointerdown
// takes the overlay down; preventing that event does not stop the click of a tap,
// and the click lands on whatever lies under the finger by then.
let endedByPress = false;
// SOMEBODY IS SIGNED IN ON THIS PAGE (#1919). This module loads from index.html
// on every page, the sign-in and setup pages included, and there is nobody
// there whose screensaver it could be: the photo request would answer 401,
// api.js would fire `auth:expired`, and the router would draw the sign-in page
// again over a form somebody is filling in. So nothing below arms the idle
// timer until the router says a session exists (armScreensaver, called by
// navigate() where it sets the current user), and forgetSessionState() takes
// it back. "Somebody" includes a paired wall display: it has no user session,
// but /auth/me answers it with an account of scope `display` (#1793).
let armed = false;

function stop(): void {
  run += 1;
  // A start by hand retired here (preview()) holds moves back no longer. Its
  // request may stay open for as long as it likes; the hand on the mouse must
  // keep the idle screensaver away from now on, not from the answer on.
  if (lastMove === Infinity) lastMove = 0;
  clearInterval(slideTimer);
  slideTimer = undefined;
  clearTimeout(clockTimer);
  clockTimer = undefined;
  overlay?.remove();
  overlay = undefined;
}

function scheduleIdle(atLeast = 0): void {
  clearTimeout(idleTimer);
  const delay = idleMs();
  if (delay) idleTimer = setTimeout(startUnattended, Math.max(delay, atLeast));
}

// WHAT THE IDLE TIMER MAY DO WITHOUT A HAND ON THE SCREEN (#2590): not on a
// device set to "never", and with "only during the night hours" not by day.
function mayRunUnattended(): boolean {
  return idleMs() > 0 && (!isScreensaverNightOnly() || isNightHours());
}

// Outside its hours it knocks again after the next idle period, so the night
// needs no touch to begin.
function startUnattended(): void {
  if (mayRunUnattended()) void start();
  else scheduleIdle();
}

function resetIdle(event?: Event): void {
  const wasVisible = Boolean(overlay);
  if (event?.type === 'pointerdown') endedByPress = wasVisible;
  stop();
  clearTimeout(idleTimer);
  if (armed) scheduleIdle();
  // A dismissing gesture belongs to the overlay and must not activate the
  // dashboard control underneath it (particularly important on wall tablets).
  if (wasVisible && event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}

/** The day it was at the place of the photo; only UTC, which names no day, is read in the household's zone (#4117). */
function takenText({ takenOn, takenAt }: Photo): string {
  if (takenOn) return dateText(takenOn);
  const date = new Date(takenAt || '');
  return Number.isNaN(date.getTime()) ? '' : dateText(date);
}

function caption(photo: Photo): string {
  const place = [photo.city, photo.country].filter(Boolean).join(', ');
  return [takenText(photo), place].filter(Boolean).join(' · ');
}

// The household's time in the household's format and zone (formatTime), on the
// full minute like the clock on the overview (dashboard.js, startClockTicker),
// so it turns when every other clock in the room does.
function tickClock(clock: HTMLElement): void {
  const now = new Date();
  clock.textContent = formatTime(now);
  clockTimer = setTimeout(() => tickClock(clock), 60_000 - (now.getSeconds() * 1000 + now.getMilliseconds()));
}

/** @param byHand started from the wall footer or the admin preview: works at any hour. */
async function start(byHand = false): Promise<boolean> {
  // A running kitchen timer (#844) keeps the screensaver away. A countdown that
  // disappears behind a photo is not a timer, and the wall tablet is exactly
  // where both of these live. The attribute is the one source, set by
  // components/wall-timer.ts; it is dropped the moment the timer rings, so a
  // finished timer nobody acknowledged does not block the screensaver forever.
  if (document.documentElement.hasAttribute('data-wall-timer')) {
    // Knock again instead of consuming the only scheduled attempt. `start()` is
    // called from a one-shot idle timeout; returning here without rescheduling
    // left the screensaver off until the next pointer, key or visibility event -
    // and on a wall tablet, "the next event" can be hours away. This way the
    // timer only postpones the screensaver, it does not switch it off.
    scheduleIdle();
    return false;
  }

  const currentRun = ++run;
  let night = isNightHours();
  try {
    const [payload] = await Promise.all([api.get('/screensaver/photos'), ensureStyle(STYLE)]);
    if (currentRun !== run) return false;
    let photos: Photo[] = payload?.data?.photos || [];
    if (!payload?.data?.enabled) return false;
    if (!photos.length) {
      // Random photos: a later request may find some, in an album of mostly videos for one.
      scheduleIdle(SLIDES_PER_BATCH * SLIDE_MS);
      return false;
    }

    overlay = document.createElement('div');
    overlay.className = 'photo-screensaver';
    overlay.setAttribute('aria-hidden', 'true');
    // Both read per start, not once at load: they are this device's choice
    // (#1766) and apply from the next start on, without a reload.
    if (isScreensaverCoverOn()) overlay.classList.add('photo-screensaver--cover');
    const image = document.createElement('img');
    image.alt = '';
    // One photo Immich has no image for is skipped: the next one follows at once.
    // Several in a row are refused images - an administrator switched this
    // display off while the screensaver was showing (#1766) - or an Immich that
    // is down: take the overlay down instead of leaving a black screen with only
    // the text moving over it, and knock again after the next idle period.
    let failed = 0;
    image.onerror = () => {
      if (currentRun !== run) return;
      failed += 1;
      if (failed < MAX_FAILED_PHOTOS) {
        // With its own full time: a slide that runs out in between would cut off
        // a request that waits for a silent Immich, and its failure with it.
        startSlides();
        show();
        return;
      }
      stop();
      scheduleIdle();
    };
    const label = document.createElement('p');
    overlay.append(image, label);
    let clock: HTMLParagraphElement | null = null;
    if (isScreensaverClockOn()) {
      clock = document.createElement('p');
      clock.className = 'photo-screensaver__clock';
      overlay.append(clock);
      tickClock(clock);
    }
    document.body.append(overlay);

    let index = Math.floor(Math.random() * photos.length);
    // NACHTS GEDIMMT, AUCH OHNE WAND (#1901). Die Nachtstunden dieses Geraets
    // (utils/night-hours.ts) - dieselben, in denen die Wand abdunkelt, aber
    // nicht an `data-wall-night` gebunden: das gibt es nur im Wand-Modus auf
    // `/`, und ein Tablet ohne Wand-Modus oder auf einer anderen Seite stuende
    // um drei Uhr hell im Flur. Gefragt bei jedem Bildwechsel, so erreicht der
    // Wechsel um 22:00 und 06:00 einen laufenden Schoner ohne Beruehrung und
    // ohne eigenen Takt; die Dimmung selbst steht in screensaver.css.
    const markNight = () => {
      if (!overlay) return;
      night = isNightHours();
      if (night) overlay.dataset.night = '';
      else delete overlay.dataset.night;
    };
    markNight();
    // A NEW BATCH ONCE THIS ONE HAS BEEN SHOWN (#3865), always in full rounds.
    // It is asked for with the last photo and taken over by the next change
    // after the answer. Until then the current batch goes on, however slow
    // Immich is: a photo that stands still is what burns in. Without an
    // answer, or with an empty one, it goes on for another round.
    let shown = 0;
    let loading = false;
    const loadNextBatch = async () => {
      loading = true;
      try {
        const next = await api.get('/screensaver/photos');
        if (next?.data?.photos?.length) photos = next.data.photos;
      } catch {
        // The current batch goes on.
      }
      shown = 0;
      loading = false;
    };
    const show = () => {
      if (!overlay) return;
      markNight();
      const photo = photos[index++ % photos.length];
      shown += 1;
      if (!loading && shown >= Math.ceil(SLIDES_PER_BATCH / photos.length) * photos.length) void loadNextBatch();
      image.classList.remove('photo-screensaver__visible');
      image.onload = () => {
        failed = 0;
        image.classList.add('photo-screensaver__visible');
      };
      image.src = `/api/v1/screensaver/photos/${encodeURIComponent(photo.id)}`;
      label.textContent = caption(photo);
      // Move the only persistent text so the screensaver itself has no fixed
      // bright pixels that could cause burn-in.
      label.dataset.position = String(index % 4);
      // The clock takes the corner diagonally opposite and moves with the
      // caption, so the two never meet and no text stays in one place.
      if (clock) clock.dataset.position = String((index + 2) % 4);
    };
    // THE NIGHT IS OVER, OR THIS DEVICE WAS SET OTHERWISE MEANWHILE (#2590, an
    // administrator changes a paired display from afar): the screensaver ends
    // here instead of standing until somebody touches it. One started by hand
    // ends only with a night it has seen; by day it was asked for.
    const change = () => {
      const nightEnded = night && !isNightHours();
      if (byHand ? isScreensaverNightOnly() && nightEnded : !mayRunUnattended()) {
        stop();
        scheduleIdle();
        return;
      }
      show();
    };
    const startSlides = () => {
      clearInterval(slideTimer);
      slideTimer = setInterval(change, SLIDE_MS);
    };
    show();
    startSlides();
    return true;
  } catch {
    // Screensaver is optional; knock again after one more idle period, without
    // waiting for input. A paired display that an administrator switches on
    // (#1766) gets its photos on the next knock instead of on the next touch,
    // and one that stays off asks once per idle period and gets its 403. Only
    // for the current run: a start() retired by stop() is not ours to re-arm.
    if (currentRun === run) scheduleIdle();
    return false;
  }
}

/**
 * A session exists from here on: arm the idle timer, without a reload and
 * without waiting for a gesture - the click that signed in came before the
 * session did. Does nothing while already armed, so a second call neither
 * pushes a running timer back nor takes a showing screensaver down.
 */
export function armScreensaver(): void {
  if (armed) return;
  armed = true;
  resetIdle();
}

/**
 * The session is gone, by sign-out or by expiry: take down what is showing,
 * retire a start still waiting for its photos (so its catch arms nothing) and
 * stay quiet until the next session.
 */
export function disarmScreensaver(): void {
  armed = false;
  stop();
  clearTimeout(idleTimer);
}

/**
 * Opens the real screensaver immediately: the admin configuration preview and
 * the start button in the wall footer (#1766).
 *
 * The mouse that clicked is still on its way off the button, and that move
 * must not dismiss what the click just started. The throttle on pointermove
 * (`lastMove`, in the listener below) is the grace period: no move counts
 * while the photos load - a move there would retire the start, and the caller
 * would say "not available" - and the first second after the answer belongs
 * to the opening. A key, a press, a touch or the wheel are deliberate and
 * dismiss at once, as always; while the photos load they retire the start,
 * and stop() ends the wait for moves with it. The press of the click itself
 * comes before this call and finds nothing to dismiss.
 */
export async function preview(): Promise<boolean> {
  stop();
  clearTimeout(idleTimer);
  lastMove = Infinity;
  const opened = await start(true);
  lastMove = Date.now();
  if (!opened) resetIdle();
  return opened;
}

for (const eventName of ['pointerdown', 'keydown', 'touchstart', 'wheel']) {
  window.addEventListener(eventName, resetIdle, { passive: false, capture: true });
}
// The click of that press. A mouse sends none, so the mark may still stand when
// the next click comes from the keyboard or a screen reader (detail 0, no press
// before it): that one always counts.
window.addEventListener('click', (event) => {
  if (!endedByPress || event.detail === 0) return;
  endedByPress = false;
  event.preventDefault();
  event.stopImmediatePropagation();
}, { capture: true });
window.addEventListener('pointermove', () => {
  const now = Date.now();
  if (now - lastMove > 1000) { lastMove = now; resetIdle(); }
}, { passive: true, capture: true });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stop(); else resetIdle();
});
// The session is gone (api.js fires this before it throws on a 401). The
// router disarms on the same event through forgetSessionState(); listening
// here as well keeps it independent of which of the two listeners runs first
// and of a start() whose own request was the one that ended the session.
window.addEventListener('auth:expired', disarmScreensaver);
// A new delay re-arms the timer at once, so it applies without a reload. Only
// while nothing is showing: the change comes from the settings page, and a
// visible screensaver there is the admin preview, which stays until dismissed.
new MutationObserver(() => {
  if (overlay) return;
  // stop() also retires a start() still waiting for its photos, so the re-armed
  // timer cannot open a second overlay on top of it. resetIdle() arms only
  // while somebody is signed in.
  resetIdle();
}).observe(document.documentElement, { attributes: true, attributeFilter: ['data-screensaver-idle'] });
// A delay chosen in another tab of this browser reaches this page through the
// storage event and then takes the same path as above.
window.addEventListener('storage', syncScreensaverIdleFromStorage);
