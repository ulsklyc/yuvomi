// BROWSER-CLOCK fixture: the marked lines ask the browser's clock.
declare const iso: string;
declare const ev: { start?: string };
declare const key: string;
declare function formatDate(value: unknown): string;
declare function formatTime(value: unknown): string;
declare function formatDayMonth(value: unknown): string;

export function now() {
  const today = new Date();
  const hour = new Date().getHours(); // clock-1
  // The variable is followed past the twelve lines the text guard looked at.
  //
  //
  //
  //
  //
  //
  //
  //
  //
  //
  const year = today.getFullYear(); // clock-2
  today.setHours(0, 0, 0, 0); // clock-3
  return () => [hour, year, (today as Date).getMonth()]; // clock-4
}
export function instant() {
  return [
    new Date(iso).getDate(), // clock-5
    new Date(ev.start!).getHours(), // clock-6
    new Date(`${key}T12:00`).getDay(), // clock-7
    new Date('2026-01-01').getMinutes(), // clock-8
  ];
}
export function sameDay(a: Date, b: Date) {
  return a.toDateString() === b.toDateString(); // clock-9
}
export function stamp(value: Date = new Date(), other?: Date) {
  return [value.getHours(), other?.getHours()]; // clock-14
}
export const arrow = (at = new Date()) => at.getDate(); // clock-15
// A name that was known in another file is no exception here.
export function formatFolderUploadTimestamp(value: Date = new Date()) {
  return value.getMinutes(); // clock-16
}
export function labels() {
  const day = new Date(`${key}T00:00:00`);
  return [
    formatDate(new Date(`${key}T00:00:00`)), // clock-10
    formatTime(new Date(`${key}T00:00`)), // clock-11
    formatDayMonth(day), // clock-12
    formatDate(new Date(`${key}-${key}-${key}T00:00:00`)), // clock-18
  ];
}

// Silent: calendar fields, a duration, a stored value under a name, a wall clock with a time,
// the key itself, another object's getter, a shadowing name, a string and a comment.
export function fine(today: { getHours(): number }) {
  const stored = new Date(iso);
  const at = new Date(`${key}T18:30:00`);
  const now = new Date();
  const shadow = (now: { getHours(): number }) => now.getHours();
  // new Date().getHours()
  return [
    new Date(2026, 0, 1).getDate(), now.getSeconds(), now.getTime(), stored.getHours(), formatDate(at), formatDate(key),
    today.getHours(), new Date(key + 'T00:00:00').getMonth(), 'new Date().getHours()', shadow(today),
  ];
}
