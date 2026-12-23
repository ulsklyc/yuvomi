/** Required controls in markup created by the Paperless controllers. */
export function paperlessControl<T extends Element>(root: ParentNode, selector: string): T {
  const control = root.querySelector(selector);
  if (!control) throw new Error(`Missing Paperless control: ${selector}`);
  return control as T;
}

/** API error fields are untrusted; UI messages use only fixed reason/status maps. */
export function paperlessApiError(error: unknown) {
  return error as { status?: number, data?: { reason?: string } } | null | undefined;
}
