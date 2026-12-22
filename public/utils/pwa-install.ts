/**
 * Shared PWA install prompt state.
 * The beforeinstallprompt event can only be used once, so settings and the
 * floating install banner coordinate through this module.
 */

type PwaInstallState = { installed: boolean; ios: boolean; canPrompt: boolean; supported: boolean };
type InstallPromptEvent = Event & {
  prompt: () => unknown;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
};
type InstallPromptOutcome =
  | { outcome: 'installed' }
  | { outcome: 'ios' }
  | { outcome: 'unavailable' }
  | { outcome: 'accepted' | 'dismissed'; platform: string };

const stateListeners = new Set<(state: PwaInstallState) => void>();

let deferredInstallPrompt: InstallPromptEvent | null = null;

function isStandaloneMode(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function isIOSInstallFlow(): boolean {
  if (isStandaloneMode()) return false;
  const platform = navigator.platform || '';
  const userAgent = navigator.userAgent || '';
  const isiPadOSDesktopMode = platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  return /iPhone|iPad|iPod/.test(userAgent) || isiPadOSDesktopMode;
}

function emitInstallStateChanged(): void {
  const state = getPwaInstallState();
  stateListeners.forEach((listener) => listener(state));
  window.dispatchEvent(new CustomEvent('pwa-install-state-changed', { detail: state }));
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e as InstallPromptEvent;
  emitInstallStateChanged();
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  emitInstallStateChanged();
});

export function getPwaInstallState(): PwaInstallState {
  const installed = isStandaloneMode();
  const ios = isIOSInstallFlow();
  return {
    installed,
    ios,
    canPrompt: !installed && !!deferredInstallPrompt,
    supported: !installed && (ios || !!deferredInstallPrompt),
  };
}

export function onPwaInstallStateChanged(listener: (state: PwaInstallState) => void): () => boolean {
  stateListeners.add(listener);
  listener(getPwaInstallState());
  return () => stateListeners.delete(listener);
}

export async function promptPwaInstall(): Promise<InstallPromptOutcome> {
  if (isStandaloneMode()) return { outcome: 'installed' };
  if (isIOSInstallFlow()) return { outcome: 'ios' };
  if (!deferredInstallPrompt) return { outcome: 'unavailable' };

  const prompt = deferredInstallPrompt;
  try {
    prompt.prompt();
    deferredInstallPrompt = null;
    emitInstallStateChanged();
    return await prompt.userChoice;
  } catch (err) {
    if (deferredInstallPrompt !== prompt) {
      deferredInstallPrompt = prompt;
      emitInstallStateChanged();
    }
    throw err;
  }
}
