import { useMemo, useState } from 'react';
import { Alert, Button, Checkbox, Icon, Label, Select, Tab, TabList, TabProvider, Table, Text, useToaster, type TableColumnConfig } from '@gravity-ui/uikit';
import { ArrowsRotateRight, Calendar, Lock, Pencil, Plus } from '@gravity-ui/icons';
import type { GitlabMilestoneType, YearMilestonesResultType } from '@reports/shared';

import {
  useAddYearMilestonesMutation,
  useCreateGitlabMilestoneMutation,
  useGetGitlabGroupsQuery,
  useGetGitlabMilestonesQuery,
  useUpdateGitlabMilestoneMutation,
} from '../../store/api';
import { useDocumentTitle } from '../../hooks/use-document-title';
import { describeError } from '../../utils/describe-error';
import PageHeader from '../../components/page-header';
import { EmptyState } from '../../components/state';
import GitlabConnectionSection from './gitlab-connection-section';
import MilestoneDialog from './milestone-dialog';
import { countByTab, filterMilestones, formatDate, MILESTONE_TABS, toMilestoneInput, yearOptions, type MilestoneForm, type MilestoneTab } from './milestones-utils';

import style from './gitlab.module.css';

const GROUP_KEY = 'gitlab-page-group';

const readStoredGroup = () => {
  try {
    return window.localStorage.getItem(GROUP_KEY) ?? '';
  } catch {
    return '';
  }
};

function GitlabPage() {
  const toaster = useToaster();
  const years = useMemo(() => yearOptions(), []);
  const [groupId, setGroupId] = useState(readStoredGroup);
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [result, setResult] = useState<{ groupName: string; year: string; data: YearMilestonesResultType } | null>(null);
  // `undefined` = the dialog is closed, null = a new milestone, an object = that one is edited.
  const [editing, setEditing] = useState<GitlabMilestoneType | null | undefined>(undefined);
  const [dialogError, setDialogError] = useState<string | null>(null);
  // Open is what GitLab itself opens a milestone list on.
  const [tab, setTab] = useState<MilestoneTab>('open');
  // Ticked rows (ids). Only open milestones can be ticked; what is no longer on screen or no longer open is simply not counted (selectedNow below).
  const [selected, setSelected] = useState<number[]>([]);
  const [isClosing, setIsClosing] = useState(false);

  useDocumentTitle('GitLab');

  const groups = useGetGitlabGroupsQuery();
  const group = groups.data?.find((candidate) => String(candidate.id) === groupId);
  // A stored group that is not in the list any more (or a different instance) is not asked for.
  const activeGroupId = group ? groupId : '';
  const milestones = useGetGitlabMilestonesQuery(activeGroupId, { skip: !activeGroupId });
  const [addYear, { isLoading: isAddingYear }] = useAddYearMilestonesMutation();
  const [createMilestone, { isLoading: isCreating }] = useCreateGitlabMilestoneMutation();
  const [updateMilestone, { isLoading: isUpdating }] = useUpdateGitlabMilestoneMutation();

  const selectGroup = (value: string) => {
    setGroupId(value);
    setResult(null);
    setSelected([]);

    try {
      window.localStorage.setItem(GROUP_KEY, value);
    } catch {
      // private mode: the choice just is not remembered
    }
  };

  const handleAddYear = async () => {
    if (!group) return;

    try {
      const data = await addYear({ groupId: activeGroupId, year }).unwrap();

      setResult({ groupName: group.fullPath, year, data });
      toaster.add({
        name: 'gitlab-year-added',
        theme: data.failed.length > 0 ? 'warning' : 'success',
        title: `Milestones ${year}: создано ${data.created.length}, уже было ${data.skipped.length}${data.failed.length ? `, не удалось ${data.failed.length}` : ''}`,
        autoHiding: 5000,
      });
    } catch (error) {
      toaster.add({ name: 'gitlab-year-error', theme: 'danger', title: 'Не удалось добавить milestones', content: describeError(error), isClosable: true });
    }
  };

  const handleSubmit = async (form: MilestoneForm) => {
    setDialogError(null);

    try {
      if (editing) {
        await updateMilestone({
          groupId: activeGroupId,
          milestoneId: editing.id,
          changes: { ...toMilestoneInput(form), state: form.closed ? 'closed' : 'active' },
        }).unwrap();
      } else {
        await createMilestone({ groupId: activeGroupId, milestone: toMilestoneInput(form) }).unwrap();
      }

      setEditing(undefined);
    } catch (error) {
      setDialogError(describeError(error));
    }
  };

  // The open milestones on screen are what can be ticked; the tick of a milestone that left the screen (another tab, closed meanwhile) is not counted.
  const counts = countByTab(milestones.data ?? []);
  const shown = filterMilestones(milestones.data ?? [], tab);
  const tickable = shown.filter((milestone) => milestone.state === 'active');
  const selectedNow = tickable.filter((milestone) => selected.includes(milestone.id));
  const allTicked = tickable.length > 0 && selectedNow.length === tickable.length;

  const toggle = (id: number, on: boolean) => setSelected((prev) => (on ? [...new Set([...prev, id])] : prev.filter((candidate) => candidate !== id)));

  const handleCloseSelected = async () => {
    if (selectedNow.length === 0 || isClosing) return;

    const names = selectedNow.map((milestone) => milestone.title);

    if (!window.confirm(`Закрыть milestones: ${names.length > 5 ? `${names.slice(0, 5).join(', ')} и ещё ${names.length - 5}` : names.join(', ')}? Открыть их снова можно в правке.`)) return;

    setIsClosing(true);

    const closed: number[] = [];
    const failed: { title: string; reason: string }[] = [];

    // One by one: GitLab has no bulk call for it, and one refusal must not stop the rest.
    for (const milestone of selectedNow) {
      try {
        await updateMilestone({ groupId: activeGroupId, milestoneId: milestone.id, changes: { state: 'closed' } }).unwrap();
        closed.push(milestone.id);
      } catch (error) {
        failed.push({ title: milestone.title, reason: describeError(error) });
      }
    }

    setSelected((prev) => prev.filter((id) => !closed.includes(id)));
    setIsClosing(false);
    toaster.add({
      name: 'gitlab-milestones-closed',
      theme: failed.length > 0 ? 'warning' : 'success',
      title: `Закрыто: ${closed.length}${failed.length ? `, не удалось: ${failed.length}` : ''}`,
      content: failed.length > 0 ? failed.map((item) => `${item.title}: ${item.reason}`).join('\n') : undefined,
      autoHiding: failed.length > 0 ? false : 4000,
      isClosable: true,
    });
  };

  const columns: TableColumnConfig<GitlabMilestoneType>[] = [
    {
      id: 'select',
      name: () => (
        <Checkbox
          size="m"
          controlProps={{ 'aria-label': 'Выбрать все открытые' }}
          checked={allTicked}
          indeterminate={selectedNow.length > 0 && !allTicked}
          disabled={tickable.length === 0}
          onUpdate={(on) => setSelected(on ? tickable.map((milestone) => milestone.id) : [])}
        />
      ),
      width: 44,
      template: (row) => (
        <Checkbox
          size="m"
          controlProps={{ 'aria-label': `Выбрать milestone ${row.title}` }}
          checked={row.state === 'active' && selected.includes(row.id)}
          disabled={row.state === 'closed'}
          onUpdate={(on) => toggle(row.id, on)}
        />
      ),
    },
    {
      id: 'title',
      name: 'Название',
      template: (row) => <span className={style.titleCell}>{row.title}</span>,
    },
    { id: 'startDate', name: 'Начало', width: 110, template: (row) => formatDate(row.startDate) },
    { id: 'dueDate', name: 'Окончание', width: 110, template: (row) => formatDate(row.dueDate) },
    {
      id: 'state',
      name: 'Статус',
      width: 110,
      template: (row) => <Label theme={row.state === 'closed' ? 'normal' : 'success'}>{row.state === 'closed' ? 'Закрыт' : 'Активен'}</Label>,
    },
    { id: 'description', name: 'Описание', template: (row) => row.description || '—' },
    {
      id: 'actions',
      name: '',
      width: 56,
      template: (row) => (
        <Button
          view="flat"
          size="s"
          aria-label={`Изменить milestone ${row.title}`}
          onClick={() => {
            setDialogError(null);
            setEditing(row);
          }}
        >
          <Icon data={Pencil} size={16} />
        </Button>
      ),
    },
  ];

  const emptyTitle = { open: 'Нет открытых milestones', closed: 'Нет закрытых milestones', all: 'В группе нет milestones' }[tab];

  const groupOptions = (groups.data ?? []).map((candidate) => ({ value: String(candidate.id), content: candidate.fullPath }));

  return (
    <div className={style.page}>
      <PageHeader title="GitLab" description="Milestones групп: просмотр, создание, изменение и заготовка на год" />

      <GitlabConnectionSection />

      <section className={style.section}>
        <div className={style.sectionHead}>
          <Text variant="subheader-2">Группа и milestones</Text>
          <Text variant="caption-2" color="secondary">
            «Добавить Milestones» создаёт 13 milestones года: весь год и по одному на месяц. Те, что в группе уже есть, не трогаются.
          </Text>
        </div>
        <div className={style.card}>
          {groups.error ? (
            <Alert
              theme="danger"
              title="Не удалось получить группы"
              message={describeError(groups.error)}
              actions={<Button view="outlined" size="s" onClick={() => void groups.refetch()}>Повторить</Button>}
            />
          ) : (
            <div className={style.row}>
              <div className={`${style.field} ${style.grow}`}>
                <label htmlFor="gitlab-group" className={style.fieldLabel}>Группа</label>
                <Select
                  id="gitlab-group"
                  size="l"
                  width="max"
                  filterable
                  placeholder={groups.isLoading ? 'Загрузка групп…' : 'Выберите группу'}
                  options={groupOptions}
                  value={activeGroupId ? [activeGroupId] : []}
                  onUpdate={([value]) => selectGroup(value ?? '')}
                  disabled={groups.isLoading}
                  loading={groups.isFetching}
                />
              </div>
              <div className={`${style.field} ${style.year}`}>
                <label htmlFor="gitlab-year" className={style.fieldLabel}>Год</label>
                <Select id="gitlab-year" size="l" width="max" options={years} value={[year]} onUpdate={([value]) => setYear(value ?? year)} />
              </div>
              <Button view="action" size="l" disabled={!group} loading={isAddingYear} onClick={() => void handleAddYear()}>
                <Icon data={Plus} size={16} />
                Добавить Milestones
              </Button>
            </div>
          )}

          {result && (
            <Alert
              theme={result.data.failed.length > 0 ? 'warning' : 'success'}
              title={`${result.groupName}, ${result.year}: создано ${result.data.created.length}, уже было ${result.data.skipped.length}, не удалось ${result.data.failed.length}`}
              message={result.data.failed.length > 0 ? (
                <ul className={style.failedList}>
                  {result.data.failed.map((item) => <li key={item.title}>{item.title}: {item.reason}</li>)}
                </ul>
              ) : undefined}
              onClose={() => setResult(null)}
            />
          )}
        </div>
      </section>

      {group && (
        <section className={style.section}>
          <div className={style.row}>
            <div className={`${style.sectionHead} ${style.grow}`}>
              <Text variant="subheader-2">Milestones: {group.fullPath}</Text>
              <Text variant="caption-2" color="secondary">{milestones.data ? `Всего: ${counts.all}` : ' '}</Text>
            </div>
            <Button view="outlined" size="m" loading={milestones.isFetching} onClick={() => void milestones.refetch()} aria-label="Обновить список">
              <Icon data={ArrowsRotateRight} size={16} />
            </Button>
            <Button view="outlined-danger" size="m" disabled={selectedNow.length === 0} loading={isClosing} onClick={() => void handleCloseSelected()}>
              <Icon data={Lock} size={16} />
              {selectedNow.length > 0 ? `Закрыть выбранные (${selectedNow.length})` : 'Закрыть выбранные'}
            </Button>
            <Button
              view="outlined"
              size="m"
              onClick={() => {
                setDialogError(null);
                setEditing(null);
              }}
            >
              <Icon data={Plus} size={16} />
              Новый milestone
            </Button>
          </div>

          <TabProvider value={tab} onUpdate={(value) => setTab(value as MilestoneTab)}>
            <TabList>
              {MILESTONE_TABS.map(({ value, label }) => (
                <Tab key={value} value={value}>{milestones.data ? `${label} (${counts[value]})` : label}</Tab>
              ))}
            </TabList>
          </TabProvider>

          {milestones.error ? (
            <Alert
              theme="danger"
              title="Не удалось получить milestones"
              message={describeError(milestones.error)}
              actions={<Button view="outlined" size="s" onClick={() => void milestones.refetch()}>Повторить</Button>}
            />
          ) : milestones.data && shown.length === 0 ? (
            <EmptyState
              icon={<Icon data={Calendar} size={28} />}
              title={emptyTitle}
              description={counts.all === 0 ? `Выберите год и нажмите «Добавить Milestones», чтобы создать ${year} и месяцы.` : 'В другой вкладке они есть.'}
            />
          ) : (
            <div className={style.tableWrap}>
              <Table columns={columns} data={shown} getRowDescriptor={(row) => ({ id: String(row.id) })} emptyMessage="Загрузка…" />
            </div>
          )}
        </section>
      )}

      {editing !== undefined && (
        <MilestoneDialog
          key={editing?.id ?? 'new'}
          milestone={editing}
          open
          saving={isCreating || isUpdating}
          error={dialogError}
          onClose={() => setEditing(undefined)}
          onSubmit={(form) => void handleSubmit(form)}
        />
      )}
    </div>
  );
}

export default GitlabPage;
