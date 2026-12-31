// Money fixture: the marked lines take or write an amount past the shared helpers.
declare const html: (parts: TemplateStringsArray, ...values: unknown[]) => unknown;
declare const amountPlaceholder: (currency: string) => string;
declare const getNumberFormat: (options: Intl.NumberFormatOptions) => Intl.NumberFormat;
export const byName = (v: number) => html`<input id="bm-amount" type="number" value="${v}">`; // number-1
export const typeFirst = `<input type="number" step="0.01" name="daily_rate">`; // number-2
export const byHelper = (c: string) => `<input type="number" id="x" placeholder="${amountPlaceholder(c)}">`; // number-3
export const plain = '<input type="number" name="purchase_price">'; // number-4
export const inner = (on: boolean) => html`<div>${on ? html`<input type="number" id="plan-budget">` : ''}</div>`; // number-5
export const text = (c: string) => html`<input id="bm-amount" type="text" inputmode="decimal" placeholder="${amountPlaceholder(c)}">`;
export const rate = '<input type="number" id="lm-fixed-rate"><input type="number" id="reminder-custom-amount">';
export const two = '<input type="number" id="lm-installments"><input type="text" id="lm-amount">';
export const second = (v: number) => getNumberFormat({ style: 'currency', currency: 'EUR' }).format(v); // format-1
export const third = new Intl.NumberFormat('de', { currency: 'EUR', style: 'currency' }); // format-2
export const share = getNumberFormat({ style: 'percent' });
export const compositeBad = { id: 'pantry-take-amount', attrs: { type: 'number', inputmode: 'decimal' } }; // number-6
export const flatObjBad = { name: 'amount', type: 'number' }; // number-7
export const helperObjBad = { id: 'item-val', attrs: { type: 'number', placeholder: amountPlaceholder('EUR') } }; // number-8
export const compositeGood = { id: 'pantry-take-amount', attrs: { type: 'text', inputmode: 'decimal' } };
export const reminderObj = { id: 'reminder-custom-amount', attrs: { type: 'number' } };
export const qtyObj = { id: 'pantry-quantity', attrs: { type: 'number' } };
export const rateObj = { id: 'lm-fixed-rate', type: 'number' };
