import { useState } from 'react';
import { Alert, Button, Card, Label, SegmentedRadioGroup, Skeleton, Text, TextInput } from '@gravity-ui/uikit';

import { formatDateTime } from '../../shared/lib/formatRelativeTime';
import {
  describeApiError,
  type VectorDimension,
  type VectorOverview,
  type VectorSkillView,
  useClearVectorSkillLevelMutation,
  useGetVectorEvidenceQuery,
  useSetVectorSkillLevelMutation,
} from '../../store/api';
import { RadarChart } from './RadarChart';
import { useSettledRefetch } from './useSettledRefetch';
import { levelText, methodLabel, percent, sourceLabel, sourceNeedsAttention, trendOf, trendText } from './vectorLabels';
import styles from './VectorPage.module.css';

const MAX_LEVEL = 5;
const MAX_NOTE = 300;

function LevelBar({ level }: { level: number | null }) {
  return (
    <span className={styles.bar} aria-hidden="true">
      {Array.from({ length: MAX_LEVEL }, (_, index) => (
        <span key={index} className={`${styles.barCell} ${level !== null && index < level ? styles.barCellOn : ''}`} />
      ))}
    </span>
  );
}

// The facts behind one skill — fetched only when the owner opens it (an interview answer is readable nowhere else).
function Evidence({ skillId }: { skillId: string }) {
  const evidence = useGetVectorEvidenceQuery(skillId);

  if (evidence.isLoading) return <Skeleton style={{ height: 40 }} />;

  if (evidence.error || !evidence.data) {
    return <Alert theme="danger" view="filled" title="Не удалось загрузить доказательства" message={describeApiError(evidence.error)} />;
  }

  if (evidence.data.length === 0) return <Text color="secondary">Доказательств нет.</Text>;

  return (
    <ul className={styles.evidence}>
      {evidence.data.map((row) => (
        <li key={row.id}>
          <Text variant="body-2">{row.text}</Text>{' '}
          <Text variant="body-1" color="secondary">
            — {sourceLabel(row.sourceKey)}, вес {row.weight}
          </Text>
        </li>
      ))}
    </ul>
  );
}

// The owner's word about a skill: it outranks the counters and the model until it is given back. A skill with no data can be set too.
function LevelEditor({ skill, onClose }: { skill: VectorSkillView; onClose: () => void }) {
  const manual = skill.method === 'manual';
  const [setLevel, setting] = useSetVectorSkillLevelMutation();
  const [clearLevel, clearing] = useClearVectorSkillLevelMutation();
  const settle = useSettledRefetch();
  const [level, setChosen] = useState<number | null>(skill.level === null ? null : Math.round(skill.level));
  const [note, setNote] = useState(manual ? (skill.note ?? '') : '');
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (level === null) return;

    setError(null);

    try {
      await setLevel({ skillId: skill.skillId, level, note: note.trim() || undefined }).unwrap();
      onClose();
    } catch (err) {
      setError(describeApiError(err));
    }
  };

  const giveBack = async () => {
    setError(null);

    try {
      await clearLevel(skill.skillId).unwrap();
      // The calculated level comes back with the rebuild that follows.
      settle();
      onClose();
    } catch (err) {
      setError(describeApiError(err));
    }
  };

  return (
    <div className={styles.levelEditor}>
      <Text variant="body-1" color="secondary">
        Ваш уровень сильнее счётчиков и модели, пока вы не вернёте расчётный. 0 — «этого у меня нет», 5 — мастерство.
      </Text>
      <SegmentedRadioGroup
        size="m"
        value={level === null ? '' : String(level)}
        onUpdate={(value) => setChosen(Number(value))}
        options={Array.from({ length: MAX_LEVEL + 1 }, (_, value) => ({ value: String(value), content: String(value), title: `Уровень ${value}` }))}
      />
      <TextInput
        size="m"
        value={note}
        placeholder="Почему так (необязательно)"
        controlProps={{ 'aria-label': 'Заметка к уровню', maxLength: MAX_NOTE }}
        onUpdate={setNote}
      />
      {error && <Alert theme="danger" view="filled" message={error} />}
      <div className={styles.actions}>
        <Button view="action" size="m" loading={setting.isLoading} disabled={level === null || clearing.isLoading} onClick={() => void save()}>
          Сохранить уровень
        </Button>
        {manual && (
          <Button view="outlined" size="m" loading={clearing.isLoading} disabled={setting.isLoading} onClick={() => void giveBack()}>
            Вернуть расчётный
          </Button>
        )}
        <Button view="flat" size="m" onClick={onClose}>
          Отмена
        </Button>
      </div>
    </div>
  );
}

function SkillRow({ skill }: { skill: VectorSkillView }) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const measured = skill.level !== null;

  return (
    <div className={styles.skillRow}>
      <div className={styles.skillHead}>
        <Text variant="body-2" className={styles.skillName}>
          {skill.name}
        </Text>
        <LevelBar level={skill.level} />
        <Text variant="body-1" color={measured ? 'primary' : 'secondary'}>
          {levelText(skill.level)}
        </Text>
        {measured && (
          <Text variant="body-1" color="secondary">
            уверенность {percent(skill.confidence)} · {methodLabel(skill.method)}
          </Text>
        )}
        {skill.method === 'manual' && (
          <Label theme="info" size="s">
            вручную
          </Label>
        )}
        {!editing && (
          <Button view="flat" size="s" aria-label={`Поправить уровень: ${skill.name}`} onClick={() => setEditing(true)}>
            Поправить
          </Button>
        )}
        {skill.evidenceCount > 0 && (
          <Button view="flat" size="s" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Скрыть' : `Доказательства: ${skill.evidenceCount}`}
          </Button>
        )}
      </div>
      {!measured && (
        <Text variant="body-1" color="secondary">
          Нет данных: бот спросит об этом в интервью или прочтёт GitHub, резюме, выгрузку LinkedIn.
        </Text>
      )}
      {skill.note && (
        <Text variant="body-1" color="secondary">
          {skill.note}
        </Text>
      )}
      {editing && <LevelEditor skill={skill} onClose={() => setEditing(false)} />}
      {open && <Evidence skillId={skill.skillId} />}
    </div>
  );
}

function DimensionCard({ dimension, delta }: { dimension: VectorDimension; delta: number | null }) {
  return (
    <Card view="outlined" className={styles.card}>
      <div className={styles.head}>
        <Text variant="subheader-2">{dimension.title}</Text>
        <Label theme="normal" size="s">
          {levelText(dimension.level)}
        </Label>
        <Text variant="body-1" color="secondary">
          замерено {dimension.measured} из {dimension.total}
        </Text>
        {trendText(delta) && (
          <Text variant="body-1" color="secondary">
            {trendText(delta)} с прошлой версии
          </Text>
        )}
      </div>
      {dimension.skills.map((skill) => (
        <SkillRow key={skill.skillId} skill={skill} />
      ))}
    </Card>
  );
}

// The profile: the radar, every skill of the taxonomy with its evidence, and where the data comes from.
export function ProfileTab({ overview }: { overview: VectorOverview }) {
  const { dimensions, history, sources, questions } = overview;
  const noData = dimensions.every((dimension) => dimension.level === null);
  const previous = history.length >= 2 ? history[history.length - 2] : null;

  return (
    <div className={styles.stack}>
      {!overview.settings.enabled && (
        <Alert theme="warning" view="filled" title="Vector выключен" message="Чтение GitHub, вопросы и спринты стоят. Включить: /vector_on в Telegram." />
      )}
      {noData && (
        <Alert
          theme="info"
          view="filled"
          title="Данных пока нет"
          message="Профиль появится, когда бот прочитает GitHub, вы ответите на вопросы интервью в Telegram или загрузите резюме (вкладка «Загрузки»). Отсутствие данных — не нулевой уровень."
        />
      )}
      {questions.open && (
        <Alert
          theme="info"
          view="outlined"
          title="Бот ждёт ответа в Telegram"
          message={`${questions.open.skillName}: ${questions.open.text}`}
        />
      )}

      <div className={styles.grid}>
        <Card view="outlined" className={styles.card}>
          <Text variant="subheader-2">Профиль по измерениям</Text>
          <RadarChart
            dimensions={dimensions.map((dimension) => ({ id: dimension.id, title: dimension.title, level: dimension.level }))}
            before={previous?.dimensions.map((point) => point.level)}
          />
          {previous && (
            <Text variant="body-1" color="secondary">
              Пунктиром — прошлая версия профиля ({formatDateTime(previous.at)}).
            </Text>
          )}
        </Card>
        <Card view="outlined" className={styles.card}>
          <Text variant="subheader-2">Интервью</Text>
          <Text variant="body-1">
            Отвечено {questions.answered}, пропущено {questions.skipped} из {questions.total}.
          </Text>
          <Text variant="body-1" color="secondary">
            Продажи и отраслевые процессы нельзя прочитать из GitHub: единственный честный источник для них — ваши ответы о реальных случаях.
          </Text>
          {dimensions.map((dimension) => (
            <div key={dimension.id} className={styles.dimRow}>
              <Text className={styles.dimName}>{dimension.title}</Text>
              <Text>{levelText(dimension.level)}</Text>
              <Text color="secondary">{trendText(trendOf(history, dimension.id))}</Text>
            </div>
          ))}
        </Card>
      </div>

      {dimensions.map((dimension) => (
        <DimensionCard key={dimension.id} dimension={dimension} delta={trendOf(history, dimension.id)} />
      ))}

      <Card view="outlined" className={styles.card}>
        <Text variant="subheader-2">Откуда данные</Text>
        {sources.length === 0 ? (
          <Text color="secondary">Источников пока нет.</Text>
        ) : (
          <ul className={styles.plainList}>
            {sources.map((source) => (
              <li key={source.key}>
                <div className={styles.head}>
                  <Text variant="body-2">{sourceLabel(source.key)}</Text>
                  <Label theme={sourceNeedsAttention(source) ? 'warning' : 'success'} size="s">
                    {source.lastError ? 'сбой' : source.lastOkAt ? 'прочитан' : 'не читался'}
                  </Label>
                  <Text variant="body-1" color="secondary">
                    {source.items} шт.{source.lastOkAt ? ` · ${formatDateTime(source.lastOkAt)}` : ''}
                  </Text>
                </div>
                {source.lastError && (
                  <Text variant="body-1" color="secondary">
                    {source.lastError}
                  </Text>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
