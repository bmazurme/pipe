// The set of group milestones one calendar year gets: «2027» for the whole year and «2027-01» … «2027-12», one per month. Pure.

export type MilestoneDefinition = { title: string; startDate: string; dueDate: string };

export const MIN_YEAR = 2000;
export const MAX_YEAR = 2100;

const pad = (value: number) => String(value).padStart(2, '0');

// Day 0 of the next month is the last day of this one (leap years included).
const lastDayOf = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

export function parseYear(value: unknown): number {
  const year = typeof value === 'number' ? value : Number(String(value ?? '').trim());

  if (!Number.isInteger(year) || year < MIN_YEAR || year > MAX_YEAR) {
    throw new Error(`Год должен быть целым числом от ${MIN_YEAR} до ${MAX_YEAR}`);
  }

  return year;
}

export function yearMilestones(year: number): MilestoneDefinition[] {
  const definitions: MilestoneDefinition[] = [{ title: String(year), startDate: `${year}-01-01`, dueDate: `${year}-12-31` }];

  for (let month = 1; month <= 12; month++) {
    definitions.push({
      title: `${year}-${pad(month)}`,
      startDate: `${year}-${pad(month)}-01`,
      dueDate: `${year}-${pad(month)}-${pad(lastDayOf(year, month))}`,
    });
  }

  return definitions;
}
