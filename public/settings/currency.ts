export async function persistCurrencySelection(select: { value: string; disabled: boolean }, previousCurrency: string, save: () => unknown): Promise<void> {
  select.disabled = true;
  try {
    await save();
  } catch (error) {
    select.value = previousCurrency;
    throw error;
  } finally {
    select.disabled = false;
  }
}
