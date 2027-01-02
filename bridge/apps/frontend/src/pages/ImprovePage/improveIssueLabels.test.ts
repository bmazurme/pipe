import { describe, expect, it } from 'vitest';

import { collectFilterValues, matchesIssueFilter, parseIssueLabels } from './improveIssueLabels';

describe('improveIssueLabels', () => {
  it('parses category and risk, ignoring other labels', () => {
    expect(parseIssueLabels(['loop', 'risk:low', 'category:security'])).toEqual({ category: 'security', risk: 'low' });
    expect(parseIssueLabels(['loop'])).toEqual({ category: null, risk: null });
  });

  it('collects the values present, risk in severity order', () => {
    const issues = [{ labels: ['risk:high', 'category:b'] }, { labels: ['risk:low', 'category:a'] }, { labels: [] }];

    expect(collectFilterValues(issues, 'risk')).toEqual(['low', 'high']);
    expect(collectFilterValues(issues, 'category')).toEqual(['a', 'b']);
  });

  it('matches unlabeled issues only under "all"', () => {
    expect(matchesIssueFilter([], { category: 'all', risk: 'all' })).toBe(true);
    expect(matchesIssueFilter([], { category: 'all', risk: 'low' })).toBe(false);
    expect(matchesIssueFilter(['risk:low'], { category: 'all', risk: 'low' })).toBe(true);
  });
});
