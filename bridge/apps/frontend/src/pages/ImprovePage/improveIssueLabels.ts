// Parsing of the `category:*` / `risk:*` labels the analysis puts on the issues it files, and the Issues tab's filter over them.

export const ALL = 'all';

export type RiskLevel = 'low' | 'medium' | 'high';

export const RISK_THEME: Record<RiskLevel, 'success' | 'warning' | 'danger'> = {
  low: 'success',
  medium: 'warning',
  high: 'danger',
};

export interface IssueLabelInfo {
  category: string | null;
  risk: string | null;
}

export function parseIssueLabels(labels: readonly string[]): IssueLabelInfo {
  let category: string | null = null;
  let risk: string | null = null;

  for (const label of labels) {
    if (category === null && label.startsWith('category:') && label.length > 'category:'.length) category = label.slice('category:'.length);
    else if (risk === null && label.startsWith('risk:') && label.length > 'risk:'.length) risk = label.slice('risk:'.length);
  }

  return { category, risk };
}

export const isRiskLevel = (value: string): value is RiskLevel => value === 'low' || value === 'medium' || value === 'high';

const RISK_ORDER = ['low', 'medium', 'high'];

// Distinct values present in the loaded issues (risk in severity order, categories alphabetically).
export function collectFilterValues(issues: ReadonlyArray<{ labels: readonly string[] }>, kind: 'category' | 'risk'): string[] {
  const values = new Set<string>();

  for (const issue of issues) {
    const value = parseIssueLabels(issue.labels)[kind];

    if (value) values.add(value);
  }

  const list = [...values];

  return kind === 'risk'
    ? list.sort((a, b) => (RISK_ORDER.indexOf(a) + 1 || 99) - (RISK_ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b))
    : list.sort((a, b) => a.localeCompare(b));
}

// An issue without the label matches only "all".
export function matchesIssueFilter(labels: readonly string[], filter: { category: string; risk: string }): boolean {
  const info = parseIssueLabels(labels);

  return (filter.category === ALL || info.category === filter.category) && (filter.risk === ALL || info.risk === filter.risk);
}

const STORAGE_KEYS = { category: 'improve.issues.category', risk: 'improve.issues.risk' } as const;

export function readStoredFilter(kind: 'category' | 'risk'): string {
  try {
    return localStorage.getItem(STORAGE_KEYS[kind]) || ALL;
  } catch {
    return ALL;
  }
}

export function storeFilter(kind: 'category' | 'risk', value: string): void {
  try {
    localStorage.setItem(STORAGE_KEYS[kind], value);
  } catch {
    // Not remembering the choice is fine.
  }
}
