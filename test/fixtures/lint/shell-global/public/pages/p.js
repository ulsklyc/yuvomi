// @ts-nocheck - the fixture is about where the global is reached, not its types.
// SHELL-GLOBAL fixture: the marked lines reach the shell through the global object.
import { navigate } from '/shell/navigation.ts';

window.yuvomi.showToast('saved'); // shell-1
window.yuvomi?.navigate?.('/'); // shell-2
export const shell = window.yuvomi; // shell-3
window['yuvomi'].navigate('/'); // shell-4
globalThis.yuvomi.navigate('/'); // shell-5
window.oikos.showToast('saved'); // shell-6
self.yuvomi.navigate('/'); // shell-7
globalThis.window?.yuvomi?.navigate?.('/'); // shell-8
globalThis.window.oikos.navigate('/'); // shell-9
/** @type {any} */ (window).yuvomi.navigate('/'); // shell-10
export const { yuvomi } = window; // shell-11
export const { oikos: old } = globalThis.window; // shell-12
export const { 'yuvomi': quoted } = window; // shell-13
export const { ['oikos']: bracketed } = window; // shell-14

// Silent: the import, a property of the same name on another object, a longer name, a string,
// a computed key that only reads a variable of that name.
export const go = () => navigate('/');
export const other = (/** @type {any} */ opts) => opts.yuvomi;
export const longer = window.yuvomiTheme;
export const text = 'window.yuvomi';
const key = { yuvomi: 'title' };
export const pick = (/** @type {'title'} */ yuvomi = 'title') => { const { [yuvomi]: value } = window; return [value, key]; };
