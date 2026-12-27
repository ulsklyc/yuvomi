import { auth } from '/api.js';
import { t } from '/i18n.js';
import { lastInputWasKeyboard } from '/components/dialog-focus.ts';
import { swapContent } from '/utils/content-swap.ts';
import { brandMarkSvg } from '/utils/brand-mark.ts';
import { attachOverlay } from '/utils/overlay-history.ts';
import { inertOutside } from '/utils/background-inert.ts';
import { html } from 'lit-html';
import { draw, foreign } from './markup.ts';

// ── Onboarding ──────────────────────────────────────────────────────────────

export const ONBOARDING_KEY = 'yuvomi-onboarded';
// Der Dialog benennt sich ueber seinen Schritt-Titel; die id steht hier, weil
// beide Seiten der Verknuepfung sie brauchen (Overlay und `fillStep()`).
const ONBOARDING_TITLE_ID = 'onboarding-step-title';
const APP_NAME_STORAGE_KEY = 'yuvomi-app-name';
const CUSTOMIZE_HINT_KEY = 'yuvomi-dash-customize-hint';

/** A viewport rectangle as getBoundingClientRect() reports it, reduced to its edges. */
interface OnboardingRect { left: number; top: number; right: number; bottom: number }
type OnboardingSide = 'above' | 'below' | 'right' | 'left';

interface OnboardingStep {
  mark?: true;
  icon?: string;
  title: string;
  body: string;
  target?: () => Element | null;
}

function getAppName() {
  return localStorage.getItem(APP_NAME_STORAGE_KEY) || 'Yuvomi';
}

function getOnboardingSteps(): OnboardingStep[] {
  const appName = getAppName();
  // Plattform-bewusste Copy (Critique P5/Paket 3): der allererste Eindruck darf
  // keine UI beschreiben, die der Nutzer nicht sieht - Desktop mit Sidebar
  // bekommt weder Bottom-Bar- noch Wischgesten-Text. Gleicher Breakpoint wie
  // der Sidebar-Umbruch (layout.css, min-width: 1024px).
  const desktop = window.matchMedia('(min-width: 1024px)').matches;
  // DIE MARKE UND DIE ECHTEN KNOEPFE (Re-Critique 2026-10-17, A1): der
  // Rundgang begann mit einem Lucide-Haus statt der Bildmarke und beschrieb
  // Leiste und Plus-Knopf nur in Worten. Schritt 1 traegt jetzt das Zeichen
  // (utils/brand-mark.ts), Schritt 2 und 3 zeigen auf das Bedienelement, das
  // der Text nennt (`target`, siehe placeSpotlight in showOnboarding).
  // SCHRITT 2 ZEIGT MODULE, KEINEN KOMPASS (R22 S9, Critique a1): `navigation`
  // ist in Lucide der Ortungspfeil - er las sich als „Standort", der Text
  // spricht von Leiste und Modulen. Schritt 3 verspricht das Wischen nur dort,
  // wo es Zeilen gibt, die es koennen (Aufgaben, Einkauf, Vorrat).
  return [
    { mark: true,           title: t('onboarding.step1Title', { name: appName }), body: t('onboarding.step1Body') },
    { icon: 'layout-grid',  title: t('onboarding.step2Title'), body: t(desktop ? 'onboarding.step2BodyDesktop' : 'onboarding.step2Body'),
      target: () => document.querySelector(desktop ? '.nav-sidebar' : '.nav-bottom__items') },
    { icon: 'plus-circle',  title: t('onboarding.step3Title'), body: t(desktop ? 'onboarding.step3BodyDesktop' : 'onboarding.step3Body'),
      target: () => [...document.querySelectorAll('.page-fab')].find(isShownOnScreen) ?? null },
  ];
}

/** Steht das Element sichtbar im Fenster? (Ziel eines Rundgang-Schritts) */
function isShownOnScreen(el: Element | null | undefined): el is Element {
  if (!el || !el.getClientRects().length) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0
    && r.top < window.innerHeight && r.left < window.innerWidth;
}

/** Abstand des Lichtrings um das gezeigte Bedienelement, in px. */
const ONBOARDING_SPOT_PAD = 6;
/** Abstand der Karte zum Lichtring und zum Fensterrand, in px. */
const ONBOARDING_CARD_GAP = 16;

/**
 * DIE KARTE STEHT AM ERKLAERTEN ELEMENT (Critique R24, G6-Rundgang-P3-1). Sie
 * stand mittig, auch wenn der Schritt die Seitenleiste erklaerte - 306 px
 * daneben am Desktop, mobil oben, waehrend der Ring unten um die Leiste lag.
 * Jetzt an der Seite des Rings, die Platz hat: ueber oder unter einem breiten
 * oder quadratischen Ziel (Leiste, Plus-Knopf), neben einem hohen
 * (Seitenleiste); quer dazu an der Mitte des Ziels ausgerichtet, im Fenster
 * gehalten. Passt sie nirgends daneben, bleibt sie in der Mitte (null).
 *
 * Rein: Rechteck des Rings, Groesse der Karte, Fenster -> linke obere Ecke.
 *
 * @param spot Rechteck des Rings
 * @param card Groesse der Karte
 * @param view Groesse des Fensters
 * @param [gap]
 * @returns Ecke der Karte samt Seite, oder null (dann bleibt sie in der Mitte)
 */
export function onboardingCardPlacement(spot: OnboardingRect, card: { width: number; height: number }, view: { width: number; height: number }, gap: number = ONBOARDING_CARD_GAP): { x: number; y: number; side: OnboardingSide } | null {
  const spotW = spot.right - spot.left;
  const spotH = spot.bottom - spot.top;
  const clamp = (value: number, max: number) => Math.round(Math.max(gap, Math.min(value, max - gap)));
  const room: Record<OnboardingSide, boolean> = {
    above: spot.top - gap * 2 >= card.height,
    below: view.height - spot.bottom - gap * 2 >= card.height,
    right: view.width - spot.right - gap * 2 >= card.width,
    left: spot.left - gap * 2 >= card.width,
  };
  const order: OnboardingSide[] = spotH > spotW ? ['right', 'left', 'below', 'above'] : ['above', 'below', 'right', 'left'];
  const side = order.find((name) => room[name]);
  if (!side) return null;
  if (side === 'above' || side === 'below') {
    return {
      side,
      x: clamp(spot.left + spotW / 2 - card.width / 2, view.width - card.width),
      y: Math.round(side === 'above' ? spot.top - gap - card.height : spot.bottom + gap),
    };
  }
  return {
    side,
    x: Math.round(side === 'right' ? spot.right + gap : spot.left - gap - card.width),
    y: clamp(spot.top + spotH / 2 - card.height / 2, view.height - card.height),
  };
}

export function showOnboarding(appContainer: HTMLElement, onDone?: () => void) {
  const steps = getOnboardingSteps();
  let current = 0;

  // Fokus vor dem Dialog merken, um ihn beim Schließen zurückzugeben.
  const previouslyFocused = document.activeElement as HTMLElement | null;

  const overlay = document.createElement('div');
  overlay.className = 'onboarding-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  // EIN DIALOG OHNE NAMEN ist fuer den Screenreader nur „Dialog". Der Name
  // kommt aus dem Schritt-Titel, den `fillStep()` ohnehin baut; die id ist
  // deshalb konstant und wandert mit dem Austausch des Karteninhalts mit
  // (WCAG 4.1.2). `aria-modal` versteckt alles dahinter - was bleibt, muss
  // sich also selbst benennen.
  overlay.setAttribute('aria-labelledby', ONBOARDING_TITLE_ID);

  const onKeydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { finish(); return; }
    if (event.key !== 'Tab') return;
    // Fokus-Trap (WCAG 2.4.3/2.1.2): der Erststart-Dialog darf den Fokus nicht
    // auf die verdeckte Seite dahinter entlassen. Fokussierbare Elemente je
    // Tab-Druck neu ermitteln, da fillStep() den Karteninhalt austauscht.
    const focusables = overlay.querySelectorAll<HTMLElement>(
      'button, [href], input, [tabindex]:not([tabindex="-1"])',
    );
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };
  document.addEventListener('keydown', onKeydown);

  /* DIE KARTE STEHT, IHR INHALT WECHSELT (R17, Bewegung). Bisher baute jeder
   * Schritt die Karte neu: sie sprang mit der Textlaenge (gemessen 327 ->
   * 353px) und die Knoepfe wanderten unter dem Zeiger weg. Jetzt bleibt die
   * Karte derselbe Knoten, `.onboarding-step` darin traegt den Schritt und
   * tauscht ueber swapContent() in Leserichtung (utils/content-swap.ts) - und
   * er ist so hoch wie der hoechste der Schritte (`fitSteps()`, gemessen
   * statt geraten: die Texte sind je Sprache verschieden lang). */
  const card = document.createElement('div');
  card.className = 'onboarding-card';
  const stepEl = document.createElement('div');
  stepEl.className = 'onboarding-step';
  card.appendChild(stepEl);

  /* DER LICHTRING (Re-Critique 2026-10-17, A1 "kein Bezug auf echte
   * Bedienelemente"). Nennt ein Schritt die Leiste oder den Plus-Knopf, liegt
   * ueber genau diesem Knopf ein Ausschnitt: der Ring traegt den Abdunkler als
   * Schatten nach aussen (`box-shadow` mit 100vmax Spreizung), das Overlay
   * selbst wird dafuer klar. So steht das echte Element scharf im Bild, der
   * Rest gedimmt - ohne Maske, ohne Kopie des Elements. Klicks faengt weiter
   * das Overlay; der Ring ist reine Anzeige (aria-hidden), der Text bleibt die
   * Aussage. Findet sich das Ziel nicht (Modul ohne Plus, ausgeblendete
   * Leiste), bleibt der Schritt so, wie er vorher war: Tafel auf Unschaerfe. */
  const spot = document.createElement('div');
  spot.className = 'onboarding-spotlight';
  spot.setAttribute('aria-hidden', 'true');
  overlay.appendChild(spot);
  overlay.appendChild(card);

  function placeSpotlight() {
    const target = steps[current].target?.();
    const shown = isShownOnScreen(target);
    overlay.classList.toggle('onboarding-overlay--spot', shown);
    if (!shown) { placeCard(null); return; }
    const r = target.getBoundingClientRect();
    const radius = parseFloat(getComputedStyle(target).borderTopLeftRadius) || 0;
    const pad = ONBOARDING_SPOT_PAD;
    spot.style.setProperty('--spot-x', `${Math.round(r.left - pad)}px`);
    spot.style.setProperty('--spot-y', `${Math.round(r.top - pad)}px`);
    spot.style.setProperty('--spot-w', `${Math.round(r.width + pad * 2)}px`);
    spot.style.setProperty('--spot-h', `${Math.round(r.height + pad * 2)}px`);
    spot.style.setProperty('--spot-r', `${Math.round(Math.min(radius + pad, (r.height + pad * 2) / 2))}px`);
    placeCard({ left: r.left - pad, top: r.top - pad, right: r.right + pad, bottom: r.bottom + pad });
  }

  /* Die Karte an den Ring (onboardingCardPlacement). Der Ortswechsel gleitet
   * wie der Ring (FLIP ueber transform, --duration-lg), unter reduzierter
   * Bewegung springt er. Ohne Ziel steht sie wieder, wie das Overlay sie
   * stellt (Mitte, mobil oben). */
  function placeCard(spotRect: OnboardingRect | null) {
    const before = card.getBoundingClientRect();
    const place = spotRect && onboardingCardPlacement(
      spotRect,
      { width: card.offsetWidth, height: card.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
    );
    overlay.classList.toggle('onboarding-overlay--anchored', Boolean(place));
    if (place) {
      card.style.setProperty('--card-x', `${place.x}px`);
      card.style.setProperty('--card-y', `${place.y}px`);
    } else {
      card.style.removeProperty('--card-x');
      card.style.removeProperty('--card-y');
    }
    const after = card.getBoundingClientRect();
    const dx = before.left - after.left;
    const dy = before.top - after.top;
    if ((Math.abs(dx) < 1 && Math.abs(dy) < 1) || !card.animate || !before.width) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    card.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], {
      duration: parseFloat(getComputedStyle(card).getPropertyValue('--onboarding-move-ms')) || 400,
      easing: getComputedStyle(card).getPropertyValue('--onboarding-move-ease').trim() || 'ease-out',
    });
  }
  const onResize = () => placeSpotlight();
  window.addEventListener('resize', onResize);

  function fitSteps() {
    stepEl.style.minBlockSize = '';
    const shown = current;
    let tallest = 0;
    for (current = 0; current < steps.length; current += 1) {
      fillStep();
      tallest = Math.max(tallest, stepEl.offsetHeight);
    }
    current = shown;
    fillStep();
    if (tallest > 0) stepEl.style.minBlockSize = `${tallest}px`;
  }

  /** Baut den Schritt `current` in die stehende Karte; gibt seinen Hauptknopf zurueck. */
  function fillStep() {
    const step = steps[current];
    const isLast = current === steps.length - 1;
    stepEl.replaceChildren();

    let icon: HTMLElement;
    if (step.mark) {
      icon = document.createElement('span');
      icon.className = 'onboarding-mark';
      icon.setAttribute('aria-hidden', 'true');
      // Das Zeichen baut utils/brand-mark.ts als String: fremdes Markup.
      draw(icon, html`${foreign(brandMarkSvg())}`, 'beforeend');
    } else {
      icon = document.createElement('i');
      icon.dataset.lucide = step.icon!;
      icon.className = 'onboarding-icon';
      icon.setAttribute('aria-hidden', 'true');
    }

    const title = document.createElement('h2');
    title.className = 'onboarding-title';
    title.id = ONBOARDING_TITLE_ID;
    // Fokusziel nach einem Tipp (focusStep), nicht in der Tab-Folge.
    title.tabIndex = -1;
    title.textContent = step.title;

    const body = document.createElement('p');
    body.className = 'onboarding-body';
    body.textContent = step.body;

    // Die Punkte sind reine Dekoration und fuer Screenreader unsichtbar; die
    // Fortschrittsansage traegt ein sr-only-Text daneben - vorher hoerte ein
    // Screenreader gar nicht, an welchem der drei Schritte er steht
    // (Critique 2026-08-27, Persona Sam).
    const dots = document.createElement('div');
    dots.className = 'onboarding-dots';
    dots.setAttribute('aria-hidden', 'true');
    steps.forEach((_, i) => {
      const dot = document.createElement('span');
      dot.className = `onboarding-dot${i === current ? ' onboarding-dot--active' : ''}`;
      dots.appendChild(dot);
    });
    const progress = document.createElement('p');
    progress.className = 'sr-only';
    progress.textContent = t('onboarding.stepProgress', { current: current + 1, total: steps.length });

    const actions = document.createElement('div');
    actions.className = 'onboarding-actions';
    actions.dataset.dialogActions = '';

    const skipBtn = document.createElement('button');
    skipBtn.className = 'btn btn--ghost';
    skipBtn.textContent = t('onboarding.skip');
    skipBtn.addEventListener('click', finish);

    const nextBtn = document.createElement('button');
    nextBtn.className = 'btn btn--primary';
    nextBtn.textContent = isLast ? t('onboarding.done') : t('onboarding.next');
    nextBtn.addEventListener('click', () => {
      if (isLast) { finish(); return; }
      current++;
      // Der Fokus geht an den NEUEN Hauptknopf (der alte ist mit dem Schritt
      // gegangen) - synchron nach dem Tausch, die Blende sperrt nichts.
      let next: HTMLButtonElement | null = null;
      swapContent(stepEl, () => { next = fillStep(); }, { direction: 1 });
      focusStep(next);
    });

    // EIN SCHRITT ZURUECK (R23 S10, Critique G6 P3 "Tour ohne Zurueck"): wer
    // den Text zur Leiste zu schnell weggetippt hat, kam nur durch einen
    // Neustart des Rundgangs zurueck. Ab Schritt 2 steht "Zurueck" vorn, wo
    // auf Schritt 1 "Ueberspringen" steht (Zurueck-Geste und Esc beenden ihn
    // weiterhin, attachOverlay unten).
    const backBtn = document.createElement('button');
    backBtn.className = 'btn btn--ghost';
    backBtn.textContent = t('common.back');
    backBtn.addEventListener('click', () => {
      current--;
      let next: HTMLButtonElement | null = null;
      swapContent(stepEl, () => { next = fillStep(); }, { direction: -1 });
      focusStep(next);
    });

    if (current > 0) actions.appendChild(backBtn);
    else if (!isLast) actions.appendChild(skipBtn);
    actions.appendChild(nextBtn);
    stepEl.appendChild(icon);
    stepEl.appendChild(title);
    stepEl.appendChild(body);
    stepEl.appendChild(dots);
    stepEl.appendChild(progress);
    stepEl.appendChild(actions);

    if (window.lucide) window.lucide.createIcons({ el: stepEl });
    placeSpotlight();
    return nextBtn;
  }

  /* KEIN RING AM FINGER (Critique R24, G6-Rundgang-P3-1). Der Fokus ging nach
   * jedem Schritt programmatisch an "Weiter", und der Knopf trug danach seinen
   * Fokusring auch nach einem Tipp (gemessen 390, touch: `:focus-visible` in
   * allen drei Schritten). Wie im Dialog (components/modal.js, Erstfokus):
   * nach Tastatur der Hauptknopf mit Ring, nach Zeiger oder auf einem
   * Touchgeraet ohne Eingabe der Titel des Schritts (`tabindex=-1`, ohne
   * Ring) - der Fokus bleibt in der Karte, und Tab fuehrt zu den Knoepfen. */
  function focusStep(button: HTMLElement | null) {
    const touch = window.matchMedia?.('(hover: none) and (pointer: coarse)').matches === true;
    if (lastInputWasKeyboard() && !touch) { button?.focus(); return; }
    stepEl.querySelector<HTMLElement>('.onboarding-title')?.focus({ preventScroll: true });
  }

  let finished = false;
  function finish() {
    if (finished) return;
    finished = true;
    document.removeEventListener('keydown', onKeydown);
    window.removeEventListener('resize', onResize);
    localStorage.setItem(ONBOARDING_KEY, '1');
    // Am Konto vermerken, nicht nur am Geraet: sonst zeigt ein neues Geraet
    // oder ein privates Fenster den Rundgang erneut, obwohl das Konto ihn
    // schon gesehen hat. Bewusst fire-and-forget - ein Netzwerkfehler hier
    // darf den Dialog nicht am Schliessen hindern; der lokale Merker faengt
    // den aktuellen Browser ohnehin ab.
    auth.markOnboardingSeen().catch(() => {});
    // Fokus dorthin zurückgeben, wo er vor dem Dialog lag, sonst auf den
    // Inhalt (`#main-content`, tabIndex -1 - wie nach einer Navigation).
    // `document.body.focus()` tat nichts, und der Fokus blieb im entfernten
    // Overlay haengen (Modern-Web-Guidance-Audit, Befund 10).
    releaseBackground();
    const restoreTarget = (previouslyFocused?.isConnected && previouslyFocused !== document.body)
      ? previouslyFocused
      : document.getElementById('main-content');
    overlay.classList.add('onboarding-overlay--out');
    overlay.addEventListener('animationend', () => overlay.remove(), { once: true });
    // Fallback falls animationend nicht feuert (prefers-reduced-motion):
    setTimeout(() => overlay.remove(), 300);
    restoreTarget?.focus?.();
    onDone?.();
  }

  appContainer.appendChild(overlay);
  // Messen kann erst ein Knoten im Baum; danach steht Schritt 1.
  fitSteps();
  // Die Seite hinter dem Rundgang ist gesperrt, solange er laeuft
  // (utils/background-inert.ts); finish() gibt sie vor dem Fokus frei.
  const releaseBackground = inertOutside(overlay);
  setTimeout(() => focusStep(stepEl.querySelector<HTMLElement>('.btn--primary')), 50);
  // Die Zurueck-Geste beendet die Einfuehrung, statt hinter ihr zu navigieren
  // (#871). `finish()` ist der EINE Weg hinaus und merkt sich das auch.
  attachOverlay(overlay, finish);
}

// Einmaliger, zurückhaltender Hinweis auf den „Anpassen"-Einstieg: Da vier Widgets
// standardmäßig hinter dem Cockpit ausgeblendet sind, macht ein sanfter Puls beim
// Erststart sichtbar, wo sie sich wieder einblenden lassen. Danach nie wieder.
export function maybeHintCustomize(container: ParentNode) {
  if (localStorage.getItem(CUSTOMIZE_HINT_KEY)) return;
  // Mobil steht der Einstieg im Menue (R19) - der Hinweis gehoert dem
  // sichtbaren Knopf.
  const btn = [...container.querySelectorAll('#dashboard-customize-btn, .dashboard-tools-btn')]
    .find((el) => el.getClientRects?.().length !== 0);
  if (!btn) return;
  const clear = () => {
    btn.classList.remove('dashboard-icon-btn--hint');
    localStorage.setItem(CUSTOMIZE_HINT_KEY, '1');
  };
  btn.classList.add('dashboard-icon-btn--hint');
  btn.addEventListener('click', clear, { once: true });
  setTimeout(clear, 6000);
}
