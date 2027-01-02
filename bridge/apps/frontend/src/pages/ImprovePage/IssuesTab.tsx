import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowUpRightFromSquare, Rocket } from '@gravity-ui/icons';
import { Alert, Button, Checkbox, Icon, Label, Select, Skeleton, Switch, Text } from '@gravity-ui/uikit';

import { formatRelativeTime } from '../../shared/lib/formatRelativeTime';
import { useAutoRetry } from '../../shared/lib/useAutoRetry';
import { getErrorMessage, ImproveIssue, useLazyListImproveIssuesQuery, useListImproveIssuesQuery, useStartImproveManyMutation, useStartImproveRunMutation } from '../../store/api';
import { EmptyState } from '../../widgets/EmptyState';
import { ContextSelect } from './ContextSelect';
import { NewIssueDialog } from './NewIssueDialog';
import { useModelOptions } from '../WorkerPage/useModelOptions';
import styles from './ImprovePage.module.css';
import { ALL, collectFilterValues, isRiskLevel, matchesIssueFilter, parseIssueLabels, readStoredFilter, RISK_THEME, storeFilter } from './improveIssueLabels';
import { blocksNewRun, readStoredModel, storeModel, RUN_STATUS_LABEL, RUN_STATUS_THEME } from './improveLabels';

export function IssuesTab({ configured }: { configured: boolean }) {
  const { options: modelOptions } = useModelOptions(true);
  const [showAll, setShowAll] = useState(false);
  const { data, isLoading, isError, isSuccess, error, isFetching, refetch } = useListImproveIssuesQuery({ all: showAll }, { skip: !configured });
  // Right after bridge restarts its first answers can fail; a few quiet retries instead of a red plaque the person has to reload away.
  const { retrying } = useAutoRetry({ isError, isFetching, isSuccess }, refetch);
  const issues = data?.issues;
  const staleSince = data?.staleSince ? new Date(data.staleSince) : null;
  const [loadFresh] = useLazyListImproveIssuesQuery();
  const [start, { isLoading: isStarting }] = useStartImproveRunMutation();
  const [startMany, { isLoading: isStartingMany }] = useStartImproveManyMutation();
  const [selected, setSelected] = useState<number[]>([]);
  const [categoryFilter, setCategoryFilter] = useState(() => readStoredFilter('category'));
  const [riskFilter, setRiskFilter] = useState(() => readStoredFilter('risk'));
  const [model, setModel] = useState(() => readStoredModel(true));
  const [contextId, setContextId] = useState<number | null>(null);
  const [batchKind, setBatchKind] = useState<'selected' | 'oldest' | null>(null);
  const [launching, setLaunching] = useState<number[]>([]);
  const [newIssueOpen, setNewIssueOpen] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ title: string; body: string } | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const handoff = (location.state as { improveIssue?: unknown } | null)?.improveIssue;

  // A card handed over from the Tasks board: open the dialog prefilled, then drop the state so a reload does not reopen it.
  useEffect(() => {
    if (handoff === undefined || !configured) return;
    const value = handoff as { title?: unknown; body?: unknown } | null;

    if (value && typeof value === 'object' && typeof value.title === 'string' && typeof value.body === 'string') {
      setDraft({ title: value.title, body: value.body });
      setNewIssueOpen(true);
    }

    navigate(location.pathname + location.search, { replace: true, state: null });
  }, [handoff, configured, navigate, location.pathname, location.search]);

  const lock = (numbers: number[]) => setLaunching((prev) => [...prev, ...numbers]);
  const unlock = (numbers: number[]) => setLaunching((prev) => prev.filter((n) => !numbers.includes(n)));

  const handleStart = async (issue: ImproveIssue) => {
    setStartError(null);
    lock([issue.number]);

    try {
      await start({ issueNumber: issue.number, model, contextId: contextId ?? undefined }).unwrap();
    } catch (err) {
      setStartError(getErrorMessage(err, 'Не удалось запустить'));
    } finally {
      unlock([issue.number]);
    }
  };

  const visible = (issues ?? []).filter((issue) => matchesIssueFilter(issue.labels, { category: categoryFilter, risk: riskFilter }));
  const startable = visible.filter((issue) => !blocksNewRun(issue.run));
  const filterOptions = (kind: 'category' | 'risk', current: string) => {
    const values = collectFilterValues(issues ?? [], kind);

    if (current !== ALL && !values.includes(current)) values.push(current);

    return [{ value: ALL, content: 'все' }, ...values.map((value) => ({ value, content: value }))];
  };
  const handleFilter = (kind: 'category' | 'risk', value: string) => {
    (kind === 'category' ? setCategoryFilter : setRiskFilter)(value);
    storeFilter(kind, value);
  };
  const resetFilters = () => {
    handleFilter('category', ALL);
    handleFilter('risk', ALL);
  };

  const chosen = selected.filter((n) => startable.some((issue) => issue.number === n));

  const handleStartMany = async (kind: 'selected' | 'oldest', numbers: number[]) => {
    setStartError(null);
    setBatchKind(kind);
    lock(numbers);

    try {
      const result = await startMany({ issueNumbers: numbers, model, contextId: contextId ?? undefined }).unwrap();

      setSelected([]);
      if (result.skipped.length) setStartError(`Запущено ${result.started.length}; не запущено: ${result.skipped.join('; ')}`);
    } catch (err) {
      setStartError(getErrorMessage(err, 'Не удалось запустить'));
    } finally {
      setBatchKind(null);
      unlock(numbers);
    }
  };

  const handleModel = (value: string) => {
    setModel(value);
    storeModel(value);
  };

  if (!configured) return null;

  return (
    <div className={styles.panel}>
      <div className={styles.toolbar}>
        <Select
          size="m"
          label="Модель:"
          value={[model]}
          onUpdate={([value]) => handleModel(value)}
          options={modelOptions}
        />
        <Select
          size="m"
          label="Направление:"
          value={[categoryFilter]}
          onUpdate={([value]) => handleFilter('category', value)}
          options={filterOptions('category', categoryFilter)}
        />
        <Select
          size="m"
          label="Риск:"
          value={[riskFilter]}
          onUpdate={([value]) => handleFilter('risk', value)}
          options={filterOptions('risk', riskFilter)}
        />
        <ContextSelect value={contextId} onChange={setContextId} />
        <Switch checked={showAll} onUpdate={setShowAll} content="Все открытые issues" />
        <Button
          view="action"
          size="m"
          disabled={chosen.length === 0 || isStartingMany}
          loading={isStartingMany && batchKind === 'selected'}
          onClick={() => void handleStartMany('selected', chosen)}
        >
          Запустить выбранные ({chosen.length})
        </Button>
        {startable.length > 0 && (
          <Button
            view="outlined"
            size="m"
            disabled={isStartingMany}
            loading={isStartingMany && batchKind === 'oldest'}
            onClick={() => void handleStartMany('oldest', startable.slice(0, 5).map((issue) => issue.number))}
          >
            Запустить {Math.min(5, startable.length)} старых
          </Button>
        )}
        <Button view="outlined" size="m" onClick={() => {
            setDraft(null);
            setNewIssueOpen(true);
          }}>
          Новая задача
        </Button>
        <Button view="outlined" size="m" loading={isFetching} onClick={() => void loadFresh({ all: showAll, fresh: true })}>
          Обновить
        </Button>
        {launching.length > 0 && (
          <Text variant="caption-2" color="secondary">
            Готовим снимок репозитория — запуск может занять до минуты
          </Text>
        )}
      </div>

      <NewIssueDialog open={newIssueOpen} initialTitle={draft?.title} initialBody={draft?.body} onClose={() => setNewIssueOpen(false)} model={model} onModelChange={handleModel} contextId={contextId} onContextChange={setContextId} />

      {startError && <Alert theme="danger" view="filled" message={startError} />}
      {isError && retrying && <Alert theme="warning" view="filled" message="Не удалось загрузить задачи — пробую ещё раз…" />}
      {isError && !retrying && <Alert theme="danger" view="filled" message={getErrorMessage(error, 'Не удалось загрузить задачи')} />}

      {staleSince && !Number.isNaN(staleSince.getTime()) && (
        <Alert
          theme="warning"
          view="filled"
          message={`GitHub недоступен — список задач от ${staleSince.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`}
        />
      )}

      {isLoading && <Skeleton style={{ height: 120 }} />}

      {issues && issues.length === 0 && (
        <EmptyState icon={Rocket} title="Открытых задач нет" description={showAll ? 'В репозитории нет открытых issues.' : 'Нет открытых issues с меткой loop — включите «Все открытые issues», создайте их из анализа или кнопкой «Новая задача».'} />
      )}

      {issues && issues.length > 0 && visible.length === 0 && (
        <EmptyState
          icon={Rocket}
          title="Фильтр скрыл все задачи"
          description="Нет задач с выбранными направлением и риском."
          action={
            <Button view="outlined" size="m" onClick={resetFilters}>
              Сбросить фильтр
            </Button>
          }
        />
      )}

      {visible.map((issue) => (
        <div key={issue.number} className={styles.row}>
          <Checkbox
            checked={selected.includes(issue.number)}
            disabled={blocksNewRun(issue.run) || launching.includes(issue.number)}
            controlProps={{ 'aria-label': `Выбрать #${issue.number}` }}
            onUpdate={(on) => setSelected(on ? [...selected, issue.number] : selected.filter((n) => n !== issue.number))}
          />
          <div className={styles.rowMain}>
            <Text variant="body-2" ellipsis title={issue.title}>
              <a href={issue.htmlUrl} target="_blank" rel="noreferrer noopener" aria-label={`Issue #${issue.number} на GitHub: ${issue.title}`}>
                #{issue.number} {issue.title}
              </a>
            </Text>
            <Text variant="caption-2" color="secondary">
              создана {formatRelativeTime(issue.createdAt)}
              {showAll && !issue.labels.includes('loop') && ' · без метки loop'}
              {issue.run?.note && ` · ${issue.run.note}`}
              {issue.run?.error && ` · ${issue.run.error}`}
            </Text>
          </div>
          <div className={styles.rowActions}>
            {(() => {
              const { category, risk } = parseIssueLabels(issue.labels);

              return (
                <>
                  {category && <Label size="xs">{`category:${category}`}</Label>}
                  {risk && (
                    <Label size="xs" theme={isRiskLevel(risk) ? RISK_THEME[risk] : 'normal'}>
                      {`risk:${risk}`}
                    </Label>
                  )}
                </>
              );
            })()}
            {issue.run && <Label theme={RUN_STATUS_THEME[issue.run.status]}>{RUN_STATUS_LABEL[issue.run.status]}</Label>}
            {issue.run?.prUrl && (
              <a href={issue.run.prUrl} target="_blank" rel="noreferrer noopener" aria-label={`PR #${issue.run.prNumber}`}>
                <Icon data={ArrowUpRightFromSquare} size={16} />
              </a>
            )}
            <Button
              view="action"
              size="s"
              disabled={blocksNewRun(issue.run) || launching.includes(issue.number)}
              loading={isStarting && launching.includes(issue.number)}
              onClick={() => void handleStart(issue)}
              aria-label={`Запустить #${issue.number}`}
            >
              Запустить
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}
