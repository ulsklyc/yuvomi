import { t } from '/i18n.js';
import { DEFAULT_CATEGORY_I18N } from '/shared/shopping-category-keys.ts';

export const DEFAULT_CATEGORY_NAME = 'Sonstiges';

export function categoryLabel(name: string): string {
  const key = DEFAULT_CATEGORY_I18N[name];
  return key ? t(key) : name;
}
