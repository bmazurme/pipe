import { useState } from 'react';
import { Alert, Button, Card, Text, TextArea } from '@gravity-ui/uikit';

import { describeApiError, type IncomeNote, useAddIncomeNoteMutation, useRemoveIncomeNoteMutation } from '../../store/api';
import styles from './IncomePage.module.css';

const MAX_NOTE_LENGTH = 2000;

// The module's context: the owner's own rules in free text. Every question to a model will carry them (anonymised); this is where they are seen and removed.
export function ContextTab({ notes }: { notes: IncomeNote[] }) {
  const [draft, setDraft] = useState('');
  const [addNote, adding] = useAddIncomeNoteMutation();
  const [removeNote, removing] = useRemoveIncomeNoteMutation();
  const error = adding.error ?? removing.error;

  const submit = async () => {
    const text = draft.trim();

    if (!text) return;

    try {
      await addNote(text).unwrap();
      setDraft('');
    } catch {
      // Shown from the mutation's own error below.
    }
  };

  return (
    <div className={styles.stack}>
      <Card className={styles.card}>
        <Text variant="subheader-2">Правила для модуля</Text>
        <Text color="secondary">
          Пишите своими словами, что учитывать и чего не предлагать («не предлагать 1С», «интересны embedded и Fusion»). Модуль передаёт эти правила в каждый
          запрос к модели, обезличенными, и ничего не помнит вне этого списка.
        </Text>
        <TextArea
          value={draft}
          onUpdate={setDraft}
          minRows={3}
          maxRows={10}
          placeholder="Новое правило"
          controlProps={{
            'aria-label': 'Новое правило',
            maxLength: MAX_NOTE_LENGTH,
          }}
        />
        <div className={styles.row}>
          <Button view="action" onClick={submit} loading={adding.isLoading} disabled={!draft.trim()}>
            Добавить
          </Button>
          <Text color="secondary">
            {draft.length} / {MAX_NOTE_LENGTH}
          </Text>
        </div>
        {error && <Alert theme="danger" message={describeApiError(error)} />}
      </Card>

      <Card className={styles.card}>
        <Text variant="subheader-2">Сейчас действуют ({notes.length})</Text>
        {notes.length === 0 ? (
          <Text color="secondary">Правил пока нет.</Text>
        ) : (
          <ul className={styles.plainList}>
            {notes.map((note) => (
              <li key={note.id} className={styles.row}>
                <Text className={styles.grow}>{note.text}</Text>
                <Text color="secondary">
                  {new Date(note.createdAt).toLocaleDateString('ru-RU')}
                  {note.source === 'telegram' ? ' · из Telegram' : ''}
                </Text>
                <Button view="flat-danger" size="s" aria-label={`Удалить правило: ${note.text}`} onClick={() => removeNote(note.id)}>
                  Удалить
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
