import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Label, Text } from '@gravity-ui/uikit';
import { ArrowUpFromLine } from '@gravity-ui/icons';

import { formatDateTime } from '../../shared/lib/formatRelativeTime';
import {
  describeApiError,
  type VectorOverview,
  type VectorUploadKind,
  type VectorUploadResult,
  useDeleteVectorUploadMutation,
  useGetVectorOverviewQuery,
  useUploadVectorFileMutation,
} from '../../store/api';
import { sourceLabel, uploadKindOf } from './vectorLabels';
import styles from './VectorPage.module.css';

// The server rebuilds the profile in the background after an upload; the page asks again after these delays so the new levels appear without a reload.
const SETTLE_AFTER_MS = [2_000, 8_000];

const KINDS: Array<{ kind: VectorUploadKind; title: string; accept: string; hint: string }> = [
  {
    kind: 'cv',
    title: 'Резюме',
    accept: '.txt,.md,.html,.htm,.docx',
    hint: 'Файл .txt, .md, .html или .docx. PDF пока не читается: сохраните резюме одним из этих форматов. Новая загрузка заменяет прежнее резюме.',
  },
  {
    kind: 'linkedin',
    title: 'Выгрузка LinkedIn',
    accept: '.zip,.csv',
    hint: 'LinkedIn → Settings → Data privacy → «Get a copy of your data» → архив .zip целиком (или один из файлов Skills / Positions / Certifications / Profile .csv). Новая загрузка заменяет прежнюю выгрузку.',
  },
];

// Documents the owner wrote about themselves. The file is read in memory and dropped; what stays is a short list of the skills it speaks for.
export function UploadsTab({ overview }: { overview: VectorOverview }) {
  const [upload, uploading] = useUploadVectorFileMutation();
  const [remove, removing] = useDeleteVectorUploadMutation();
  const { refetch } = useGetVectorOverviewQuery();
  const inputs = useRef<Partial<Record<VectorUploadKind, HTMLInputElement | null>>>({});
  const [result, setResult] = useState<{ kind: VectorUploadKind; data: VectorUploadResult } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [settling, setSettling] = useState(0);

  useEffect(() => {
    if (settling === 0) return undefined;

    const timers = SETTLE_AFTER_MS.map((delay) => setTimeout(() => void refetch(), delay));

    return () => timers.forEach(clearTimeout);
  }, [settling, refetch]);

  const send = async (kind: VectorUploadKind, file: File) => {
    setError(null);
    setResult(null);

    try {
      setResult({ kind, data: await upload(file).unwrap() });
      setSettling((value) => value + 1);
    } catch (err) {
      setError(describeApiError(err));
    }
  };

  const drop = async (kind: VectorUploadKind) => {
    setError(null);

    try {
      await remove(kind).unwrap();
      setResult(null);
      setSettling((value) => value + 1);
    } catch (err) {
      setError(describeApiError(err));
    }
  };

  const uploads = overview.sources.filter((source) => uploadKindOf(source) !== null);

  return (
    <div className={styles.stack}>
      <Alert
        theme="info"
        view="outlined"
        message="Документ — это то, что вы сами о себе написали, поэтому он весит меньше, чем работа, видная в репозитории. Файл на сервере не хранится; остаётся короткий список найденных навыков. Тексты загрузок не отправляются в модель."
      />
      {error && <Alert theme="danger" view="filled" title="Не получилось" message={error} onClose={() => setError(null)} />}

      <div className={styles.grid}>
        {KINDS.map(({ kind, title, accept, hint }) => (
          <Card key={kind} view="outlined" className={styles.card}>
            <Text variant="subheader-2">{title}</Text>
            <Text variant="body-1" color="secondary">
              {hint}
            </Text>
            <input
              ref={(element) => {
                inputs.current[kind] = element;
              }}
              className={styles.fileInput}
              type="file"
              accept={accept}
              aria-label={`Выбрать файл: ${title}`}
              onChange={(event) => {
                const file = event.target.files?.[0];

                event.target.value = '';

                if (file) void send(kind, file);
              }}
            />
            <div className={styles.actions}>
              <Button view="action" size="m" loading={uploading.isLoading} onClick={() => inputs.current[kind]?.click()}>
                <Button.Icon>
                  <ArrowUpFromLine />
                </Button.Icon>
                Загрузить
              </Button>
            </div>
          </Card>
        ))}
      </div>

      {result && (
        <Alert
          theme="success"
          view="filled"
          title={`Прочитано: ${result.data.documents.join(', ')}`}
          message={
            <div className={styles.form}>
              <Text>
                Найдено навыков: {result.data.skills.length} (доказательств: {result.data.items}). Профиль пересчитывается — уровни появятся через несколько секунд.
              </Text>
              <ul className={styles.plainList}>
                {result.data.skills.slice(0, 12).map((skill) => (
                  <li key={skill.skillId}>
                    {skill.name} — вес {skill.weight}
                  </li>
                ))}
              </ul>
              {result.data.skipped.length > 0 && <Text color="secondary">Не использовано: {result.data.skipped.join(', ')}.</Text>}
            </div>
          }
          onClose={() => setResult(null)}
        />
      )}

      <Card view="outlined" className={styles.card}>
        <Text variant="subheader-2">Что сейчас в профиле из загрузок</Text>
        {uploads.length === 0 ? (
          <Text color="secondary">Ничего не загружено.</Text>
        ) : (
          <ul className={styles.plainList}>
            {uploads.map((source) => {
              const kind = uploadKindOf(source);

              return (
                <li key={source.key} className={styles.head}>
                  <Text variant="body-2">{sourceLabel(source.key)}</Text>
                  <Label theme="success" size="s">
                    {source.items} доказательств
                  </Label>
                  <Text variant="body-1" color="secondary">
                    {source.lastOkAt ? formatDateTime(source.lastOkAt) : ''}
                  </Text>
                  {kind && (
                    <Button view="flat-danger" size="s" loading={removing.isLoading} onClick={() => void drop(kind)}>
                      Удалить (нужен код)
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
