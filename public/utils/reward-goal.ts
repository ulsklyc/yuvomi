/**
 * Modul: Belohnungen - naechstes Ziel
 * Zweck: EINE Regel dafuer, worauf ein Punktestand gerade zulaeuft. Die
 *        Belohnungen-Seite zeichnet damit den Balken in jeder Mitgliedszeile,
 *        das Dashboard-Widget den Balken des Kindes und der Eltern-Uebersicht.
 *        Zwei eigene Fassungen liefen auseinander, sobald eine davon lernt,
 *        was "vergriffen" heisst - und genau das ist der Fall, der hier steht.
 * Abhaengigkeiten: keine (reine Funktionen, im Browser und in Node ladbar)
 */

export type RewardCatalogItem = {
  id?: number;
  name: string;
  cost: number;
  icon?: string | null;
  picture_id?: number | null;
  is_active?: number;
  remaining?: number | null;
};
/** On the way to `target`; the chosen goal reached; or everything affordable, which has no target. */
export type RewardGoal =
  | { reached: false; pct: number; chosen?: true; missing: number; target: RewardCatalogItem }
  | { reached: true; pct: number; chosen: true; target: RewardCatalogItem }
  | { reached: true; pct: number; chosen?: undefined; target?: undefined };

/*
 * VERGRIFFEN IST SO GUT WIE NICHT DA - fuer alles, was auf eine Einloesung
 * zulaeuft (#1310). `remaining` kommt vom Server: `null` heisst unbegrenzt, `0`
 * heisst, jede Einheit ist vergeben. Eine Praemie mit 0 bleibt im Katalog
 * sichtbar, damit der Haushalt sieht, dass es sie gibt - aber sie taugt weder
 * als Ziel eines Fortschrittsbalkens noch als Angebot im Einloese-Dialog.
 */
export function isRedeemable(c: RewardCatalogItem): boolean {
  return c.is_active !== 0 && c.remaining !== 0;
}

/**
 * Worauf laeuft dieser Stand zu?
 *
 * Das Ziel ist die GUENSTIGSTE einloesbare Praemie, die noch nicht reicht - der
 * naechste Schritt, nicht der groesste Wunsch. Reicht der Stand schon fuer
 * alles, ist das Ziel erreicht; gibt es gar keine einloesbare Praemie, gibt es
 * auch kein Ziel (null) - ein leerer Balken wuerde dann einen Weg behaupten,
 * den niemand angelegt hat.
 *
 * Ein negativer Stand (Korrekturbuchung) fuellt den Balken nicht unter null,
 * die fehlenden Punkte zaehlen aber ehrlich ab dort: wer bei -5 steht, braucht
 * fuer eine 60er-Praemie 65, nicht 60.
 *
 * @param balance
 * @param catalog
 * @returns
 */
function nextRewardGoal(balance: number, catalog: RewardCatalogItem[] | undefined): RewardGoal | null {
  const active = (Array.isArray(catalog) ? catalog : []).filter(isRedeemable);
  if (!active.length) return null;
  const have = Number(balance) || 0;
  const target = active
    .filter((c) => c.cost > have)
    .sort((a, b) => a.cost - b.cost)[0];
  if (!target) return { reached: true, pct: 100 };
  const pct = Math.max(0, Math.min(100, Math.round((have / target.cost) * 100)));
  return { reached: false, pct, missing: target.cost - have, target };
}

/** Up to this price a chosen goal is drawn as tiles, one tile per point (#1359). */
const MAX_TILE_POINTS = 30;

/**
 * THE rule for a member's bar (#1359), for the rewards page and the dashboard tile:
 * the chosen reward while it can still be had, else nextRewardGoal(). A deleted,
 * deactivated or sold-out goal therefore never leaves an empty bar. `chosen` marks
 * the first case.
 *
 * @param balance
 * @param catalog
 * @param [goalId]
 */
export function rewardGoal(balance: number, catalog: RewardCatalogItem[] | undefined, goalId: number | null = null): RewardGoal | null {
  const target = goalId == null ? null : (catalog || []).find((c) => c.id === goalId && isRedeemable(c));
  if (!target) return nextRewardGoal(balance, catalog);
  const have = Number(balance) || 0;
  if (have >= target.cost) return { reached: true, chosen: true, pct: 100, target };
  const pct = Math.max(0, Math.round((have / target.cost) * 100));
  return { reached: false, chosen: true, pct, missing: target.cost - have, target };
}

/**
 * The tiles of a bar, or null where it stays a plain bar: only a chosen goal counts
 * in tiles, so that a tile is a step towards that one thing. Below zero more points
 * are missing than the reward has tiles, so there are none either (#1607).
 */
export function goalTiles(balance: number, goal: RewardGoal | null): { total: number; filled: number } | null {
  if (!goal?.chosen || !goal.target || Number(balance) < 0) return null;
  const total = goal.target.cost;
  if (total > MAX_TILE_POINTS) return null;
  return { total, filled: Math.min(total, Number(balance) || 0) };
}
