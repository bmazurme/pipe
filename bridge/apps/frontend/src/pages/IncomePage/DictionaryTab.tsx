import { useState } from 'react';
import { Alert, Button, Card, Label, Switch, Text, TextArea, TextInput } from '@gravity-ui/uikit';

import {
  describeApiError,
  type IncomeTerm,
  useAddIncomeTermMutation,
  useCheckIncomeTextMutation,
  useRemoveIncomeTermMutation,
  useUpdateIncomeTermMutation,
} from '../../store/api';
import styles from './IncomePage.module.css';

// The module's own dictionary (separate from Purge, filled from scratch): every text that goes to a model has each word replaced by its placeholder,
// and a text in which a word survived (glued to another one, inside a link) is not sent at all. «Проверить» shows what a model would see.
export function DictionaryTab({ dictionary }: { dictionary: IncomeTerm[] }) {
  const [term, setTerm] = useState('');
  const [placeholder, setPlaceholder] = useState('');
  const [sample, setSample] = useState('');
  const [addTerm, adding] = useAddIncomeTermMutation();
  const [updateTerm, updating] = useUpdateIncomeTermMutation();
  const [removeTerm, removing] = useRemoveIncomeTermMutation();
  const [check, checked] = useCheckIncomeTextMutation();
  const error = adding.error ?? updating.error ?? removing.error;

  const submit = async () => {
    if (!term.trim()) return;

    try {
      await addTerm({
        term: term.trim(),
        ...(placeholder.trim() ? { placeholder: placeholder.trim() } : {}),
      }).unwrap();
      setTerm('');
      setPlaceholder('');
    } catch {
      // Shown from the mutation's own error below.
    }
  };

  return (
    <div className={styles.stack}>
      <Card className={styles.card}>
        <Text variant="subheader-2">Словарь обезличивания</Text>
        <Text color="secondary">
          Имена, логины, домены, почта, названия проектов — всё, что выдаёт вас. Перед отправкой в модель каждое слово заменяется на замену (регистр не важен),
          в ответе модели возвращается обратно. Если слово осталось в тексте (например, слитно с другим), текст не отправляется.
        </Text>
        <div className={styles.row}>
          <TextInput className={styles.grow} value={term} onUpdate={setTerm} placeholder="Слово" controlProps={{ 'aria-label': 'Слово', maxLength: 255 }} />
          <TextInput
            className={styles.grow}
            value={placeholder}
            onUpdate={setPlaceholder}
            placeholder="Замена (пусто — ANON_N)"
            controlProps={{ 'aria-label': 'Замена', maxLength: 64 }}
          />
          <Button view="action" onClick={submit} loading={adding.isLoading} disabled={term.trim().length < 2}>
            Добавить
          </Button>
        </div>
        {error && <Alert theme="danger" message={describeApiError(error)} />}
        {dictionary.length === 0 ? (
          <Text color="secondary">Словарь пуст: пока ничего не заменяется.</Text>
        ) : (
          <ul className={styles.plainList}>
            {dictionary.map((entry) => (
              <li key={entry.id} className={styles.row}>
                <Text className={styles.grow}>{entry.term}</Text>
                <Label theme="info">{entry.placeholder}</Label>
                <Switch
                  checked={entry.enabled}
                  onUpdate={(enabled) => updateTerm({ id: entry.id, enabled })}
                  title={entry.enabled ? 'Заменяется' : 'Выключено'}
                  controlProps={{ 'aria-label': `${entry.term}: заменять` }}
                />
                <Button view="flat-danger" size="s" aria-label={`Удалить ${entry.term}`} onClick={() => removeTerm(entry.id)}>
                  Удалить
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className={styles.card}>
        <Text variant="subheader-2">Проверить текст</Text>
        <Text color="secondary">Вставьте текст — покажу, что увидит модель. Ничего никуда не отправляется.</Text>
        <TextArea
          value={sample}
          onUpdate={setSample}
          minRows={3}
          maxRows={12}
          controlProps={{
            'aria-label': 'Текст для проверки',
            maxLength: 50000,
          }}
        />
        <div className={styles.row}>
          <Button onClick={() => check(sample)} loading={checked.isLoading} disabled={!sample.trim()}>
            Проверить
          </Button>
        </div>
        {checked.error && <Alert theme="danger" message={describeApiError(checked.error)} />}
        {checked.data && (
          <>
            {checked.data.leaks.length > 0 ? (
              <Alert
                theme="danger"
                title="Такой текст не будет отправлен"
                message={`В нём остались слова из словаря: ${checked.data.leaks.join(', ')}. Добавьте написание, в котором они встречаются, или уберите их.`}
              />
            ) : (
              <Alert theme="success" message={`Можно отправлять: заменено слов — ${checked.data.replaced}.`} />
            )}
            <pre className={styles.preview} aria-label="Что увидит модель">
              {checked.data.text}
            </pre>
          </>
        )}
      </Card>
    </div>
  );
}
