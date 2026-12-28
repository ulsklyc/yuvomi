/**
 * Types of public/sw.js, for public/tsconfig.sw.json only.
 * lib "webworker" types `self` as a worker of any kind; this adds what a service worker has:
 * its events, `clients`, `registration`, `skipWaiting()` and the two lists the build writes at
 * the top of dist/sw.js (scripts/build/service-worker.ts).
 * `.d.mts` on purpose: the other projects take `types/*.d.ts`, and these globals are wrong
 * in a page. So no project has to exclude this file.
 */
declare global {
  interface WorkerGlobalScopeEventMap {
    install: ExtendableEvent;
    activate: ExtendableEvent;
    fetch: FetchEvent;
    message: ExtendableMessageEvent;
    push: PushEvent;
    notificationclick: NotificationEvent;
  }
  interface WorkerGlobalScope {
    readonly clients: Clients;
    readonly registration: ServiceWorkerRegistration;
    skipWaiting(): Promise<void>;
    __PRECACHE__?: string[];
    __LOCALES__?: string[];
  }
  const clients: Clients;
}

export {};
