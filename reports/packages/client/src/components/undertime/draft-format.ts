import type { TimesheetDraftItemType } from '@reports/shared';

const hoursFormatter = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });

export const formatHours = (value: number) => `${hoursFormatter.format(value)} ч`;
export const dayTitle = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', weekday: 'long', timeZone: 'UTC' });
export const dayShort = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', weekday: 'short', timeZone: 'UTC' });
export const itemKey = (item: Pick<TimesheetDraftItemType, 'projectId' | 'kind' | 'iid'>) => `${item.projectId}:${item.kind}:${item.iid}`;
export const itemName = (item: TimesheetDraftItemType) => `${item.kind === 'MergeRequest' ? '!' : '#'}${item.iid}${item.title ? ` ${item.title}` : ''}`;

/** One line of a draft as the person edits it: the suggestion, whether it is wanted, and the hours as typed. */
export type DraftRow = { item: TimesheetDraftItemType; checked: boolean; text: string };

export const rowsOf = (items: TimesheetDraftItemType[]): DraftRow[] => items.map((item) => ({ item, checked: true, text: String(item.hours).replace('.', ',') }));
