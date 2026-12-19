import { useState } from 'react';
import { Alert, Button, Card, Checkbox, Text, TextInput } from '@gravity-ui/uikit';

import { Dialog } from '../../shared/ui/Dialog';
import { describeApiError, type VectorForgetResult, useForgetVectorMutation, useLazyExportVectorQuery } from '../../store/api';
import styles from './VectorPage.module.css';

// The word the owner types to confirm: a click is not enough for something that cannot be undone.
const FORGET_WORD = 'забыть';

function download(text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');

  link.href = url;
  link.download = 'vector-export.json';
  link.click();
  URL.revokeObjectURL(url);
}

function ForgetDialog({ onClose, onDone }: { onClose: () => void; onDone: (result: VectorForgetResult) => void }) {
  const [forget, state] = useForgetVectorMutation();
  const [word, setWord] = useState('');
  const [keepOn, setKeepOn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setError(null);

    try {
      onDone(await forget({ disable: !keepOn }).unwrap());
      onClose();
    } catch (err) {
      setError(describeApiError(err));
    }
  };

  return (
    <Dialog open onClose={onClose} maxWidth="s" aria-labelledby="vector-forget-title">
      <Dialog.Header caption="Забыть всё" id="vector-forget-title" />
      <Dialog.Body>
        <div className={styles.form}>
          <Text>
            Будут удалены профиль и всё, из чего он построен: доказательства, версии, ответы интервью, прогнозы, спринты, предложенные репозитории и источники.
            Это нельзя отменить. Сначала скачайте выгрузку, если она нужна.
          </Text>
          <Text color="secondary">
            Не удалятся сообщения, уже отправленные в Telegram, созданные репозитории на GitHub и проекты в Lab.
          </Text>
          <Checkbox size="m" checked={keepOn} onUpdate={setKeepOn} content="Не выключать Vector (иначе завтра он не прочитает GitHub заново)" />
          <TextInput
            size="m"
            value={word}
            placeholder={`Напишите «${FORGET_WORD}»`}
            controlProps={{ 'aria-label': 'Подтверждение' }}
            onUpdate={setWord}
          />
          {error && <Alert theme="danger" view="filled" message={error} />}
        </div>
      </Dialog.Body>
      <Dialog.Footer
        textButtonCancel="Отмена"
        textButtonApply="Забыть всё (нужен код)"
        propsButtonApply={{ view: 'outlined-danger', loading: state.isLoading, disabled: word.trim().toLowerCase() !== FORGET_WORD }}
        onClickButtonCancel={onClose}
        onClickButtonApply={() => void run()}
      />
    </Dialog>
  );
}

// The owner's right to take everything out and to have it forgotten. Both ask for the second-factor code.
export function DataTab() {
  const [exportAll, exporting] = useLazyExportVectorQuery();
  const [error, setError] = useState<string | null>(null);
  const [forgetOpen, setForgetOpen] = useState(false);
  const [forgotten, setForgotten] = useState<VectorForgetResult | null>(null);

  const handleExport = async () => {
    setError(null);

    const result = await exportAll();

    if (result.data === undefined) {
      setError(describeApiError(result.error));

      return;
    }

    download(result.data);
  };

  return (
    <div className={styles.stack}>
      {error && <Alert theme="danger" view="filled" message={error} onClose={() => setError(null)} />}
      {forgotten && (
        <Alert
          theme="success"
          view="filled"
          title="Забыто"
          message={
            <div className={styles.form}>
              <ul className={styles.plainList}>
                {forgotten.removed
                  .filter((row) => row.count > 0)
                  .map((row) => (
                    <li key={row.what}>
                      {row.what}: {row.count}
                    </li>
                  ))}
              </ul>
              {forgotten.notes.map((note) => (
                <Text key={note}>{note}</Text>
              ))}
            </div>
          }
          onClose={() => setForgotten(null)}
        />
      )}

      <div className={styles.grid}>
        <Card view="outlined" className={styles.card}>
          <Text variant="subheader-2">Выгрузка</Text>
          <Text variant="body-1" color="secondary">
            Всё, что Vector хранит о вас, одним файлом JSON и в открытом виде: профиль, доказательства, ответы интервью, прогнозы, спринты. Не отправляйте файл в чат или репозиторий.
          </Text>
          <div className={styles.actions}>
            <Button view="outlined" size="m" loading={exporting.isFetching} onClick={() => void handleExport()}>
              Скачать (нужен код)
            </Button>
          </div>
        </Card>
        <Card view="outlined" className={styles.card}>
          <Text variant="subheader-2">Забыть всё</Text>
          <Text variant="body-1" color="secondary">
            Удаляет профиль и всё, из чего он построен. По умолчанию выключает Vector, чтобы он не собрал профиль заново.
          </Text>
          <div className={styles.actions}>
            <Button view="outlined-danger" size="m" onClick={() => setForgetOpen(true)}>
              Забыть всё…
            </Button>
          </div>
        </Card>
      </div>

      {forgetOpen && <ForgetDialog onClose={() => setForgetOpen(false)} onDone={setForgotten} />}
    </div>
  );
}
