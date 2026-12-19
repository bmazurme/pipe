import { Card, Label, Text } from '@gravity-ui/uikit';
import { BookOpen } from '@gravity-ui/icons';

import { formatDateTime } from '../../shared/lib/formatRelativeTime';
import type { VectorOverview } from '../../store/api';
import { EmptyState } from '../../widgets/EmptyState';
import styles from './VectorPage.module.css';

const KIND_LABEL: Record<string, string> = { article: 'статья', repo: 'репозиторий', practice: 'практика' };

// This week's sprint, as it went to Telegram. The buttons (done, 👍, 👎, create a repository) live there; the page only shows where it stands.
export function SprintTab({ overview }: { overview: VectorOverview }) {
  const { sprint } = overview;

  if (!sprint) {
    return (
      <EmptyState
        icon={BookOpen}
        title="Спринтов ещё не было"
        description={
          overview.settings.sprintEnabled
            ? 'Первый придёт в понедельник утром, когда в профиле будет что закрывать. Сразу: /vector_sprint_now в Telegram.'
            : 'Спринты выключены: /vector_sprint_plan on в Telegram.'
        }
      />
    );
  }

  const done = sprint.items.filter((item) => item.doneAt !== null).length;

  return (
    <div className={styles.stack}>
      <div className={styles.head}>
        <Text variant="header-1">Неделя {sprint.weekKey}</Text>
        <Label theme={done === sprint.items.length ? 'success' : 'normal'} size="s">
          сделано {done} из {sprint.items.length}
        </Label>
        <Text variant="body-1" color="secondary">
          {sprint.sentAt ? `отправлен ${formatDateTime(sprint.sentAt)}` : 'ещё не отправлен'}
        </Text>
      </div>
      {sprint.items.map((item) => (
        <Card key={item.id} view="outlined" className={styles.card}>
          <div className={styles.head}>
            <Text variant="subheader-2">{item.title}</Text>
            <Label theme="normal" size="s">
              {KIND_LABEL[item.kind] ?? item.kind}
            </Label>
            <Text variant="body-1" color="secondary">
              {item.skillName} · ~{item.minutes} мин
            </Text>
            {item.doneAt && (
              <Label theme="success" size="s">
                ✅ сделано
              </Label>
            )}
            {item.feedback === 1 && <Text>👍</Text>}
            {item.feedback === -1 && <Text>👎</Text>}
          </div>
          {item.why && (
            <Text variant="body-1" color="secondary">
              {item.why}
            </Text>
          )}
          {item.url && (
            <a href={item.url} target="_blank" rel="noopener noreferrer">
              {item.url}
            </a>
          )}
        </Card>
      ))}
    </div>
  );
}
