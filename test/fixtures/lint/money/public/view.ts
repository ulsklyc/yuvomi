declare const getNumberFormat: (options: Intl.NumberFormatOptions) => Intl.NumberFormat;
export const a = (s: string) => Number(s.replace(',', '.')); // swap-1
export const b = (s: string) => Number(s.replace(/,/g, '.')); // swap-2
export const c = (s: string) => s.replaceAll('.', ','); // swap-3
export const d = (s: string) => s.replace(/\./g, ','); // swap-4
export const e = (s: string) => s.replace(/[,]/, '.'); // swap-5
export const f = (s: string) => s.replace(',', ' ').replace(/[^0-9]/g, '.');
// Outside the budget a tile may format its own currency.
export const g = getNumberFormat({ style: 'currency', currency: 'EUR' });
