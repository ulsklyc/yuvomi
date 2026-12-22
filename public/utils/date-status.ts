/**
 * Modul: Ablauf-Status fuer ein einzelnes Datum (Date status)
 * Zweck: "wie steht dieses Datum zu heute" als EINE Rechnung fuer jedes Modul,
 *        das einen Ablauf-Chip zeigt - vorher nur in
 *        public/utils/inventory-warranty.ts, das jetzt eine Fassade darueber
 *        ist, damit bestehende Inventar-Importe unveraendert bleiben.
 * Abhängigkeiten: public/shared/date.ts
 */
import { parseLocalDateKey, todayKey as householdToday } from '/shared/date.ts';

/** Vorlauf in Tagen, ab dem ein Datum als "läuft bald ab" gilt. */
export const DATE_STATUS_ALERT_DAYS = 30;

/**
 * @param dateKey - YYYY-MM-DD, oder null/leer
 * @param todayKey
 */
export function dateStatus(dateKey: string | null | undefined, todayKey: string = householdToday()): { state: 'valid' | 'expiring' | 'expired'; endDateKey: string; days: number } | null {
  if (!dateKey) return null;
  const days = Math.round(((parseLocalDateKey(dateKey) as unknown as number) - (parseLocalDateKey(todayKey) as unknown as number)) / 86_400_000);
  const state = days < 0 ? 'expired' : days <= DATE_STATUS_ALERT_DAYS ? 'expiring' : 'valid';
  return { state, endDateKey: dateKey, days };
}
