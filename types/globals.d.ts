// Globale Typen der Browser-Seite, die kein Import liefert. Gepflegt von Hand,
// weil die Quelle Objektliterale in public/shell/module-app.ts (YuvomiApi) und
// public/night-hours.js sind.

type YuvomiFn = (...args: any[]) => any;

interface YuvomiApi {
  navigate: YuvomiFn;
  openSearch: YuvomiFn;
  showToast: YuvomiFn;
  feedbackScope: YuvomiFn;
  setThemeColor: YuvomiFn;
  setDisabledModules: YuvomiFn;
  setHiddenModules: YuvomiFn;
  setModuleOrder: YuvomiFn;
  moduleOrder: YuvomiFn;
  setMobileNavOrder: YuvomiFn;
  refreshThirdPartyModules: YuvomiFn;
  isModuleDisabled: YuvomiFn;
  invalidateModuleCounts: YuvomiFn;
  primeModuleCountsFrom: YuvomiFn;
  takeStartPreferences: YuvomiFn;
  replacePageFab: YuvomiFn;
  applyTheme: YuvomiFn;
  restoreThemeColor: YuvomiFn;
  clearSession: YuvomiFn;
}

interface Window {
  /** Definition: public/shell/module-app.ts (moduleGlobal); fuer Drittmodule zugesagt sind nur navigate und showToast. */
  yuvomi: YuvomiApi;
  /** Legacy-Alias fuer Drittanbieter-Module (public/router.ts). */
  oikos: YuvomiApi;
  lucide?: any;
  /** Definition: public/shell/router/more-sheet.ts; navigate() closes the more sheet with it. */
  _closeMoreSheet?: (options?: { restoreFocus?: boolean }) => void;
  /** Definition: public/boot-fetch.js (klassisches Skript); api.js holt dort die Vorab-Antworten ab. */
  __yuvomiTakeBoot?: (url: string | null) => Promise<Response> | null;
  /** Nur im Service Worker: vom Build vorangestellt (scripts/build/service-worker.ts). */
  __PRECACHE__?: string[];
  /** Nur im Service Worker: vom Build vorangestellt (scripts/build/service-worker.ts). */
  __LOCALES__?: string[];
}

/** Definition: /lucide.min.js, copied by the build from the npm package lucide (classic script, sets the global `lucide`); the folder pages call it bare. */
declare var lucide: { createIcons(options?: { el?: Element | null }): void };

/** Definition: public/night-hours.js (klassisches Skript, legt das Objekt auf globalThis). */
declare var yuvomiNightHours: {
  KEY: string;
  ZONE_KEY: string;
  DEFAULT_FROM: number;
  DEFAULT_TO: number;
  parse: YuvomiFn;
  serialize: YuvomiFn;
  read: YuvomiFn;
  readZone: YuvomiFn;
  hourIn: YuvomiFn;
  isNight: YuvomiFn;
};

/**
 * Vite (Phase 1a, Abschnitt D): `import.meta.glob` in public/shell/router/page-loader.ts und
 * `import.meta.env` in public/sw-register.js. Nur die zwei Stellen, die der
 * Code nutzt, statt `vite/client` mit allen Asset-Modulen.
 */
interface ImportMeta {
  glob(pattern: string | string[]): Record<string, () => Promise<any>>;
  readonly env?: { readonly DEV: boolean };
}

/** Definition: public/shell/router/shortcuts.ts dispatches it on `document`; the calendar page listens. */
interface DocumentEventMap {
  'yuvomi:calendar-command': CustomEvent<{ command?: string; view?: string }>;
}

/** Browser fields that lib.dom does not know: iOS home-screen apps, client hints, data saver. */
interface Navigator {
  readonly standalone?: boolean;
  readonly userAgentData?: { readonly platform?: string };
  readonly connection?: { readonly saveData?: boolean };
}
