// ZONE-FORMATTER fixture: the marked lines are a second formatter with a zone.
declare const zone: string;
export const a = new Intl.DateTimeFormat('de', { timeZone: zone }); // zone-1
export const b = new Intl.DateTimeFormat('de', { hour: '2-digit', timeZone: 'Europe/Berlin' }); // zone-2
export const c = (timeZone: string) => new Date(0).toLocaleTimeString('de', { timeZone }); // zone-3
export const d = { 'timeZone': zone }; // zone-4

// Silent: UTC converts nothing, a type and a parameter are no formatter, reading is not setting.
export const e = new Intl.DateTimeFormat('de', { timeZone: 'UTC' });
export const f = new Intl.DateTimeFormat('de', { timeZone: "UTC" as const });
export function g({ timeZone }: { timeZone: string | null }) { return timeZone; }
