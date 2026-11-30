import { useMemo, useState } from 'react';
import { Dialog, DialogBody, DialogFooter, DialogHeader, RadioGroup, SegmentedRadioGroup, Select, Text } from '@gravity-ui/uikit';

import type { RowData } from '../../hocs/with-table-sorting';
import {
  defaultExportIdentifier,
  defaultExportSort,
  exportedName,
  sortReportRows,
  type ExportIdentifier,
  type ExportSort,
  type ExportSortDirection,
  type ExportSortField,
} from '../../utils/export-report';

import reportStyle from './report.module.css';

const fieldOptions: { value: ExportSortField; content: string }[] = [
  { value: 'number', content: 'Номер задачи' },
  { value: 'created', content: 'Дата создания' },
  { value: 'name', content: 'Наименование задачи' },
  { value: 'status', content: 'Статус задачи' },
  { value: 'time', content: 'Часы' },
];

const directionOptions: { value: ExportSortDirection; content: string }[] = [
  { value: 'asc', content: 'Возрастание' },
  { value: 'desc', content: 'Убывание' },
];

const identifierOptions: { value: ExportIdentifier; title: string }[] = [
  { value: 'number', title: 'Номер задачи' },
  { value: 'created', title: 'Дата создания' },
  { value: 'created-number', title: 'Дата создания и в скобках номер задачи' },
];

// Shown when no row of the report has both a number and a creation date to use as the example.
const sampleRow = { id: 'sample', name: '1029 crm Название задачи', status: '', time: 1, created: '20241103090000', meta: { sort: false } } as RowData;

const hoursFormatter = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });

const tasksWord = (count: number) => {
  const last = count % 10;
  const lastTwo = count % 100;

  if (last === 1 && lastTwo !== 11) return 'задача';
  if (last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14)) return 'задачи';

  return 'задач';
};

type Props = {
  open: boolean;
  onClose: () => void;
  onExport: (options: { sort: ExportSort; identifier: ExportIdentifier }) => void;
  // The report as it is on the page: the summary and the examples under each choice are made from it.
  report?: RowData[];
};

// The sort and what the task column starts with are asked for before every export: the file is written exactly as chosen here.
// Every way to start the name shows how the first task of this report would look, so nothing has to be imagined.
function ExportDialog({ open, onClose, onExport, report = [] }: Props) {
  const [field, setField] = useState<ExportSortField>(defaultExportSort.field);
  const [direction, setDirection] = useState<ExportSortDirection>(defaultExportSort.direction);
  const [identifier, setIdentifier] = useState<ExportIdentifier>(defaultExportIdentifier);

  const tracked = useMemo(() => report.filter((item) => item.time > 0), [report]);
  const hours = useMemo(() => tracked.reduce((sum, item) => sum + item.time, 0), [tracked]);
  const example = useMemo(
    () => sortReportRows(report, { field, direction }).find((item) => item.created !== '' && /^\s*\d+/.test(item.name)) ?? sampleRow,
    [report, field, direction],
  );
  const nothingToExport = report.length > 0 && tracked.length === 0;

  return (
    <Dialog open={open} onClose={onClose} size="s" className={reportStyle.exportDialog}>
      <DialogHeader caption="Выгрузка в Excel" />
      <DialogBody>
        <div className={reportStyle.exportForm}>
          {report.length > 0 && (
            <Text variant="body-2" color={nothingToExport ? 'danger' : 'secondary'} className={reportStyle.exportSummary}>
              {nothingToExport
                ? 'Нет задач с затраченным временем — выгружать нечего'
                : `В файл попадёт ${tracked.length} ${tasksWord(tracked.length)} · ${hoursFormatter.format(hours)} ч`}
            </Text>
          )}

          <section className={reportStyle.exportSection} aria-labelledby="export-sort-title">
            <Text id="export-sort-title" variant="subheader-1">Сортировка</Text>
            <Select
              label="По"
              value={[field]}
              onUpdate={([value]) => setField(value as ExportSortField)}
              options={fieldOptions}
              width="max"
            />
            <SegmentedRadioGroup
              width="max"
              value={direction}
              onUpdate={(value) => setDirection(value as ExportSortDirection)}
              aria-label="Порядок сортировки"
            >
              {directionOptions.map((option) => (
                <SegmentedRadioGroup.Option key={option.value} value={option.value}>
                  {option.content}
                </SegmentedRadioGroup.Option>
              ))}
            </SegmentedRadioGroup>
          </section>

          <section className={reportStyle.exportSection} aria-labelledby="export-name-title">
            <Text id="export-name-title" variant="subheader-1">Начало названия задачи</Text>
            <RadioGroup
              direction="vertical"
              value={identifier}
              onUpdate={(value) => setIdentifier(value as ExportIdentifier)}
              aria-labelledby="export-name-title"
              className={reportStyle.exportIdentifier}
            >
              {identifierOptions.map((option) => (
                <RadioGroup.Option key={option.value} value={option.value} content={
                  <span className={reportStyle.exportChoice}>
                    <span>{option.title}</span>
                    <Text variant="caption-2" color="secondary" className={reportStyle.exportExample}>
                      {exportedName(example, option.value)}
                    </Text>
                  </span>
                } />
              ))}
            </RadioGroup>
          </section>
        </div>
      </DialogBody>
      <DialogFooter
        onClickButtonCancel={onClose}
        onClickButtonApply={() => onExport({ sort: { field, direction }, identifier })}
        propsButtonApply={{ disabled: nothingToExport }}
        textButtonApply="Выгрузить"
        textButtonCancel="Отмена"
      />
    </Dialog>
  );
}

export default ExportDialog;
