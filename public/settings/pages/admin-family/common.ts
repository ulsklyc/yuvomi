/**
 * Module: family sheet, shared parts
 * Purpose: what the parts of the family sheet (settings/pages/admin-family.ts lists them) share:
 *          the household they work on, what the server offers, the roles, the error line of a
 *          dialog and the notice of an empty or failed list.
 * Dependencies: lit-html, /i18n.js, /components/toggle-row.ts, /utils/lit-draw.ts.
 */
import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { formSwitchRowHtml } from '/components/toggle-row.ts';
import { foreign, type Markup } from '/utils/lit-draw.ts';
import type { FamilyMember, PermissionCatalog } from '/settings/family-users.ts';
import type { SettingsUser } from '/settings/registry.ts';

/** The members one drawn sheet works on. `users` lives on between two reads of the server. */
export interface Household {
  container: HTMLElement;
  currentUser: SettingsUser | null;
  users: FamilyMember[];
  /** Draws the list again; the focus goes back to the handle of `focusId`. */
  renderMembers: (focusId?: number | null) => void;
}

/**
 * Properties of the server, read once per sheet: they belong to no single member.
 * - `sso` (#847): without SSO an account without a password would be one nobody gets into.
 * - `homeAssistant`: Home Assistant is the source of SSO. It gives no e-mail address, so binding
 *   the account by its id is the only way to run one without a password.
 * - `catalog` (#869): the names behind the starting rights of an invitation. Without it the hint
 *   loses the names, the choice still works - the server resolves it.
 */
export const server: { sso: boolean; homeAssistant: boolean; catalog: PermissionCatalog | null } = {
  sso: false, homeAssistant: false, catalog: null,
};

const FAMILY_ROLES = ['dad', 'mom', 'parent', 'child', 'grandparent', 'relative', 'other'];

export function familyRoleLabel(role: string | null | undefined) {
  return t(`settings.familyRole${String(role || 'other').replace(/(^|_)([a-z])/g, (_, __, c) => c.toUpperCase())}`);
}

export function familyRoleOptions(selected: string | null | undefined = 'other') {
  return FAMILY_ROLES.map((role) => html`<option value="${role}" ?selected=${role === selected}>${familyRoleLabel(role)}</option>`);
}

export function showError(element: HTMLElement | null | undefined, message: string) {
  if (!element) return;
  element.textContent = message || t('common.errorGeneric');
  element.hidden = false;
}

export function clearError(element: HTMLElement | null | undefined) {
  if (!element) return;
  element.textContent = '';
  element.hidden = true;
}

/**
 * The empty state or the error card of one of the two lists. A `<ul>` holds only `<li>`: a `<p>` or
 * `<div>` right in it is invalid, and screen readers count the list wrong (axe `list`).
 */
export function listNotice(content: string | Node): Markup {
  return typeof content === 'string' ? html`<li class="form-hint">${content}</li>` : html`<li>${content}</li>`;
}

export function switchRow({ id, label, hint = '', checked = false }: { id: string; label: string; hint?: string; checked?: boolean }) {
  return foreign(formSwitchRowHtml({ label, checked, hint, hintId: hint ? `${id}-hint` : null, attrs: { id } }));
}

/*
 * WHAT A NEW CHILD ACCOUNT BRINGS ALONG (R20). The role `child` starts with rights of its own
 * (CHILD_START_PERMISSIONS in server/permissions.js): no budget, no fasting, housekeeping only to
 * read. Whoever adds the child reads it here, not first in the rights sheet. The hint stands only
 * while the role is chosen, and `aria-describedby` goes with it: a text referred to by id is read
 * out even when hidden (accname).
 */
export function childStartHint(id: string): Markup {
  return html`<p class="form-hint" id="${id}" hidden>${t('settings.childStartHint')}</p>`;
}

export function bindChildStartHint(panel: HTMLElement, selectId: string, hintId: string) {
  const select = panel.querySelector<HTMLSelectElement>(`#${selectId}`);
  const hint = panel.querySelector<HTMLElement>(`#${hintId}`);
  if (!select || !hint) return;
  const sync = () => {
    const child = select.value === 'child';
    hint.hidden = !child;
    if (child) select.setAttribute('aria-describedby', hint.id);
    else select.removeAttribute('aria-describedby');
  };
  select.addEventListener('change', sync);
  sync();
}

/** ` · `-joined parts of a meta line, or nothing. */
export function metaLine(parts: Array<string | null | undefined | false>) {
  const text = parts.filter(Boolean).join(' · ');
  return text ? html`<span class="settings-member__meta">${text}</span>` : nothing;
}
