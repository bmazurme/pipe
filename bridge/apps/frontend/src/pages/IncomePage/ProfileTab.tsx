import { useEffect, useState } from 'react';
import { Alert, Button, Card, Label, Skeleton, Text, TextArea } from '@gravity-ui/uikit';

import { describeApiError, useGetIncomeProfileQuery, useUpdateIncomeSettingsMutation } from '../../store/api';
import styles from './IncomePage.module.css';

const MAX_PROFILE_TEXT = 5000;
const pct = (share: number) => `${Math.round(share * 100)}%`;

const STATE_LABELS = {
  ok: { theme: 'success', text: 'используется' },
  empty: { theme: 'warning', text: 'профиля пока нет' },
  failed: { theme: 'danger', text: 'не отвечает' },
  standby: { theme: 'normal', text: 'в резерве' },
} as const;

// The profile the models will get (INCOME-PLAN.md, stage 2): skills and directions from the first source that answers (Vector), the owner's own words
// (always there — the pool's last member), and the text after the dictionary, with what would stop it from being sent.
export function ProfileTab({ ownText }: { ownText: string }) {
  const profile = useGetIncomeProfileQuery();
  const [draft, setDraft] = useState(ownText);
  const [save, saving] = useUpdateIncomeSettingsMutation();

  useEffect(() => setDraft(ownText), [ownText]);

  return (
    <div className={styles.stack}>
      <Card className={styles.card}>
        <Text variant="subheader-2">Откуда профиль</Text>
        {profile.isLoading && <Skeleton style={{ height: 60 }} />}
        {profile.error && <Alert theme="danger" message={describeApiError(profile.error)} />}
        {profile.data && (
          <>
            {profile.data.sources.length === 0 ? (
              <Text color="secondary">Ни один модуль не дал профиль: используется только ваш текст ниже.</Text>
            ) : (
              <ul className={styles.plainList}>
                {profile.data.sources.map((source) => (
                  <li key={source.name} className={styles.row}>
                    <Text variant="body-2">{source.name}</Text>
                    <Label theme={STATE_LABELS[source.state].theme}>{STATE_LABELS[source.state].text}</Label>
                    {source.error && <Text color="danger">{source.error}</Text>}
                  </li>
                ))}
              </ul>
            )}
            {profile.data.usedSource === null && profile.data.sources.length > 0 && (
              <Text color="secondary">Навыков от источников нет — модели получат ваш текст и активы. Профиль навыков строится на странице Vector.</Text>
            )}
          </>
        )}
      </Card>

      {profile.data && profile.data.skills.length > 0 && (
        <Card className={styles.card}>
          <Text variant="subheader-2">
            Навыки ({profile.data.usedSource}
            {profile.data.updatedAt ? `, ${new Date(profile.data.updatedAt).toLocaleDateString('ru-RU')}` : ''})
          </Text>
          <ul className={styles.plainList}>
            {[...profile.data.skills]
              .sort((a, b) => b.level - a.level)
              .map((skill) => (
                <li key={`${skill.area}:${skill.name}`} className={styles.row}>
                  <Text className={styles.grow}>{skill.name}</Text>
                  <Text color="secondary">{skill.area}</Text>
                  <Label>{`${skill.level} / 5`}</Label>
                  <Text color="secondary">уверенность {pct(skill.confidence)}</Text>
                </li>
              ))}
          </ul>
          {profile.data.directions.length > 0 && (
            <>
              <Text variant="subheader-1">Направления</Text>
              <ul className={styles.plainList}>
                {profile.data.directions.map((direction) => (
                  <li key={`${direction.horizonYears}:${direction.name}`} className={styles.row}>
                    <Text className={styles.grow}>
                      через {direction.horizonYears} г.: {direction.name}
                    </Text>
                    <Text color="secondary">
                      соответствие {pct(direction.fit)}, {direction.demand === null ? 'спрос не измерен' : `спрос ${pct(direction.demand)}`}
                    </Text>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
      )}

      <Card className={styles.card}>
        <Text variant="subheader-2">О себе</Text>
        <Text color="secondary">
          Своими словами: опыт, что умеете и любите делать, чем хотите заниматься. Это часть профиля всегда — даже когда источники не отвечают.
        </Text>
        <TextArea value={draft} onUpdate={setDraft} minRows={4} maxRows={14} controlProps={{ 'aria-label': 'О себе', maxLength: MAX_PROFILE_TEXT }} />
        <div className={styles.row}>
          <Button view="action" onClick={() => save({ profileText: draft })} loading={saving.isLoading} disabled={draft === ownText}>
            Сохранить
          </Button>
          <Text color="secondary">
            {draft.length} / {MAX_PROFILE_TEXT}
          </Text>
        </div>
        {saving.error && <Alert theme="danger" message={describeApiError(saving.error)} />}
      </Card>

      {profile.data && (
        <Card className={styles.card}>
          <Text variant="subheader-2">Что увидит модель</Text>
          {profile.data.preview.leaks.length > 0 ? (
            <Alert
              theme="danger"
              title="Профиль не будет отправлен"
              message={`В нём остались слова из словаря: ${profile.data.preview.leaks.join(', ')}. Добавьте в словарь написание, в котором они встречаются.`}
            />
          ) : (
            <Text color="secondary">Заменено слов: {profile.data.preview.replaced}. Слова, которых нет в словаре, уходят как есть — проверьте текст.</Text>
          )}
          <pre className={styles.preview} aria-label="Профиль для модели">
            {profile.data.preview.text}
          </pre>
        </Card>
      )}
    </div>
  );
}
