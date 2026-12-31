const BUDGET_CATEGORY_LABEL_KEYS: Record<string, string> = {
  income: 'budget.categoryIncome',
  housing: 'budget.categoryHousing',
  food: 'budget.categoryFood',
  insurance: 'budget.categoryInsurance',
  utilities: 'budget.categoryUtilities',
  health: 'budget.categoryHealth',
  family: 'budget.categoryFamily',
  home: 'budget.categoryHome',
  clothing: 'budget.categoryClothing',
  transport: 'budget.catTransport',
  personal_health: 'budget.catPersonalHealth',
  leisure: 'budget.catLeisure',
  shopping_clothing: 'budget.catShoppingClothing',
  education: 'budget.catEducation',
  financial_other: 'budget.catFinancialOther',
  subscriptions: 'budget.catSubscriptions',
  Erwerbseinkommen: 'budget.catEarnedIncome',
  Kapitalerträge: 'budget.catInvestmentIncome',
  'Geschenke & Transfers': 'budget.catTransferGiftIncome',
  Sozialleistungen: 'budget.catGovernmentBenefits',
  'Sonstiges Einkommen': 'budget.catOtherIncome',
};

export function budgetCategoryLabelKey(category: unknown): string | null {
  const key = String(category || '').trim();
  return BUDGET_CATEGORY_LABEL_KEYS[key] ?? null;
}

/**
 * @param category
 * @param fallback
 * @param translate
 */
export function budgetCategoryLabel(category: string | null | undefined, fallback = '', translate: ((key: string) => string) | null = null): string {
  const labelKey = budgetCategoryLabelKey(category);
  if (labelKey && typeof translate === 'function') return translate(labelKey);
  const key = String(category || '').trim();
  return fallback || key;
}

const SUBCATEGORY_LABELS = (t: (key: string) => string): Record<string, string> => ({
  saving:                   t('budget.catSaving'),
  rent_mortgage:            t('budget.subcatRentMortgage'),
  condominium:              t('budget.subcatCondominium'),
  utilities:                t('budget.subcatUtilities'),
  internet_tv_phone:        t('budget.subcatInternetTvPhone'),
  renovation_maintenance:   t('budget.subcatRenovationMaintenance'),
  cleaning:                 t('budget.subcatCleaning'),
  groceries:                t('budget.subcatGroceries'),
  restaurants_bars:         t('budget.subcatRestaurantsBars'),
  snacks_fast_food:         t('budget.subcatSnacksFastFood'),
  bakery:                   t('budget.subcatBakery'),
  fuel:                     t('budget.subcatFuel'),
  parking_tolls:            t('budget.subcatParkingTolls'),
  public_transport:         t('budget.subcatPublicTransport'),
  apps_taxi:                t('budget.subcatAppsTaxi'),
  maintenance_insurance:    t('budget.subcatMaintenanceInsurance'),
  pharmacy:                 t('budget.subcatPharmacy'),
  health_insurance:         t('budget.subcatHealthInsurance'),
  gym_sports:               t('budget.subcatGymSports'),
  beauty_cosmetics:         t('budget.subcatBeautyCosmetics'),
  travel:                   t('budget.subcatTravel'),
  streaming:                t('budget.subcatStreaming'),
  events:                   t('budget.subcatEvents'),
  hobbies:                  t('budget.subcatHobbies'),
  clothes_shoes:            t('budget.subcatClothesShoes'),
  electronics:              t('budget.subcatElectronics'),
  gifts:                    t('budget.subcatGifts'),
  courses_college:          t('budget.subcatCoursesCollege'),
  school_supplies:          t('budget.subcatSchoolSupplies'),
  languages:                t('budget.subcatLanguages'),
  loans_interest:           t('budget.subcatLoansInterest'),
  bank_fees:                t('budget.subcatBankFees'),
  insurance_other:          t('budget.subcatInsuranceOther'),
  investments:              t('budget.subcatInvestments'),
  taxes:                    t('budget.subcatTaxes'),
  subscription_entertainment: t('budget.subcatSubscriptionEntertainment'),
  subscription_productivity:  t('budget.subcatSubscriptionProductivity'),
  subscription_utilities:     t('budget.subcatSubscriptionUtilities'),
  subscription_health:        t('budget.subcatSubscriptionHealth'),
  subscription_education:     t('budget.subcatSubscriptionEducation'),
  subscription_other:         t('budget.subcatSubscriptionOther'),
});

/** The label of a budget subcategory: the translation of a shipped key, else its name. */
export function budgetSubcategoryLabel(key: string, fallback: string, translate: (key: string) => string): string {
  return SUBCATEGORY_LABELS(translate)[key] ?? fallback;
}
