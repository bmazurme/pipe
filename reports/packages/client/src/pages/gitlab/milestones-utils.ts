import type { GitlabMilestoneType, MilestoneInputType } from '@reports/shared';

// The year select: last year (to catch up), this one and five ahead.
export function yearOptions(now = new Date()): { value: string; content: string }[] {
  const current = now.getFullYear();

  return Array.from({ length: 7 }, (_, i) => String(current - 1 + i)).map((year) => ({ value: year, content: year }));
}

export type MilestoneForm = { title: string; description: string; startDate: string; dueDate: string; closed: boolean };

export const emptyMilestoneForm: MilestoneForm = { title: '', description: '', startDate: '', dueDate: '', closed: false };

// What the form says is wrong with it, or undefined.
export function milestoneFormProblem(form: MilestoneForm): string | undefined {
  if (!form.title.trim()) return 'Укажите название';

  if (form.startDate && form.dueDate && form.startDate > form.dueDate) return 'Дата начала позже даты окончания';

  return undefined;
}

// An empty date field means «no date»: null clears it on the server.
export function toMilestoneInput(form: MilestoneForm): MilestoneInputType {
  return {
    title: form.title.trim(),
    description: form.description,
    startDate: form.startDate || null,
    dueDate: form.dueDate || null,
  };
}

export function formatDate(value: string | null): string {
  if (!value) return '—';

  const [year, month, day] = value.split('-');

  return year && month && day ? `${day}.${month}.${year}` : value;
}

export type MilestoneTab = 'open' | 'closed' | 'all';

// GitLab's own names for the three views of a milestone list.
export const MILESTONE_TABS: { value: MilestoneTab; label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'closed', label: 'Closed' },
  { value: 'all', label: 'All' },
];

export function filterMilestones(milestones: GitlabMilestoneType[], tab: MilestoneTab): GitlabMilestoneType[] {
  if (tab === 'all') return milestones;

  return milestones.filter((milestone) => (tab === 'closed') === (milestone.state === 'closed'));
}

export function countByTab(milestones: GitlabMilestoneType[]): Record<MilestoneTab, number> {
  return {
    open: filterMilestones(milestones, 'open').length,
    closed: filterMilestones(milestones, 'closed').length,
    all: milestones.length,
  };
}
