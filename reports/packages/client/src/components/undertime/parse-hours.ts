const MIN_HOURS = 0.25;
const MAX_HOURS = 12;

// «1,5» and «1.5» both mean an hour and a half; anything else is not an amount. The amount is rounded to a quarter of an hour.
export const parseHours = (text: string): number | null => {
  const value = Number(text.trim().replace(',', '.'));

  return Number.isFinite(value) && value >= MIN_HOURS && value <= MAX_HOURS ? Math.round(value * 4) / 4 : null;
};
