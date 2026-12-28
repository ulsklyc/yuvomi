// @ts-nocheck - the fixture is about where the global is reached, not its types.
// SHELL-GLOBAL fixture, TypeScript: a cast or `!` around the global object hides nothing.
(window as any).yuvomi?.navigate('/'); // shell-1
(window as unknown as Record<string, any>).yuvomi.navigate('/'); // shell-2
window!.yuvomi.navigate('/'); // shell-3
(globalThis.window as any)?.oikos.navigate('/'); // shell-4

// Silent: a cast of another object.
export const other = (opts: unknown) => (opts as { yuvomi: string }).yuvomi;
