import { useRef, useState } from 'react';
import { TrashBin } from '@gravity-ui/icons';
import { Alert, Button, Card, Icon, Label, Skeleton, Text, TextArea, TextInput } from '@gravity-ui/uikit';
import { Dialog } from '../../shared/ui/Dialog';

import {
  CodexCredential,
  useCreateCodexCredentialMutation,
  useDeleteCodexCredentialMutation,
  useListCodexCredentialsQuery,
  useReplaceCodexCredentialMutation,
} from '../../store/api';
import { formatRelativeTime } from '../../shared/lib/formatRelativeTime';
import { SectionHeader } from '../../widgets/SectionHeader';
import styles from './WorkerPage.module.css';

const MAX_FILE_BYTES = 64 * 1024;

// The ChatGPT sign-ins the 'codex' model runs on (OpenAI's Codex CLI on the owner's ChatGPT plan instead of a paid API key). A sign-in is the
// auth.json that `codex login` writes; bridge keeps it encrypted and leases it to one run at a time, because Codex refreshes it and its refresh
// token works only once.
export function CodexCredentialsCard() {
  const { data: credentials, isLoading, isError, refetch } = useListCodexCredentialsQuery();
  const [createCredential, { isLoading: isCreating }] = useCreateCodexCredentialMutation();
  const [replaceCredential, { isLoading: isReplacing }] = useReplaceCodexCredentialMutation();
  const [deleteCredential] = useDeleteCodexCredentialMutation();
  const [name, setName] = useState('');
  const [authJson, setAuthJson] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pendingReplace, setPendingReplace] = useState<CodexCredential | null>(null);
  const [replaceJson, setReplaceJson] = useState('');
  const [replaceError, setReplaceError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<CodexCredential | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const readFile = async (file: File | undefined, into: (text: string) => void, fail: (message: string) => void) => {
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      fail('Файл слишком большой для auth.json');
      return;
    }
    into(await file.text());
  };

  const handleCreate = async () => {
    if (!name.trim() || !authJson.trim()) return;
    setError(null);
    try {
      await createCredential({ name: name.trim(), authJson: authJson.trim() }).unwrap();
      setName('');
      setAuthJson('');
    } catch (err) {
      setError(typeof err === 'string' ? err : 'Не удалось сохранить вход Codex');
    }
  };

  const closeReplace = () => {
    setPendingReplace(null);
    setReplaceJson('');
    setReplaceError(null);
  };

  const handleReplace = async () => {
    if (!pendingReplace || !replaceJson.trim()) return;
    setReplaceError(null);
    try {
      await replaceCredential({ id: pendingReplace.id, authJson: replaceJson.trim() }).unwrap();
      closeReplace();
    } catch (err) {
      setReplaceError(typeof err === 'string' ? err : 'Не удалось заменить вход Codex');
    }
  };

  const handleDelete = async (credential: CodexCredential) => {
    setError(null);
    try {
      await deleteCredential(credential.id).unwrap();
    } catch {
      setError(`Не удалось удалить вход «${credential.name}»`);
    }
  };

  return (
    <Card view="outlined" className={styles.card}>
      <SectionHeader title="Codex (подписка ChatGPT)" />
      <Text color="secondary" variant="caption-2">
        Модель «Codex» запускает Codex CLI под вашим аккаунтом ChatGPT — расходуются лимиты подписки, а не баланс API.
        Чтобы не делить вход с Mac, войдите отдельно:{' '}
        <code>CODEX_HOME=$(mktemp -d) codex login</code> → «Sign in with ChatGPT», затем загрузите{' '}
        <code>$CODEX_HOME/auth.json</code> сюда и удалите эту папку. Вход хранится в bridge зашифрованным и выдаётся одной задаче
        за раз.
      </Text>

      {isLoading && <Skeleton height={40} />}

      {isError && (
        <Alert
          theme="danger"
          view="filled"
          message="Не удалось загрузить входы Codex"
          actions={
            <Button view="outlined" size="s" onClick={() => void refetch()}>
              Повторить
            </Button>
          }
        />
      )}

      {!isLoading && !isError && credentials && credentials.length === 0 && (
        <Text color="secondary" variant="body-2">
          Входов пока нет — задачи и чаты на Codex не запустятся.
        </Text>
      )}

      {credentials && credentials.length > 0 && (
        <ul className={styles.jobList}>
          {credentials.map((credential) => (
            <li key={credential.id} className={styles.credentialRow}>
              <div className={styles.credentialInfo}>
                <Text variant="body-2">{credential.name}</Text>
                <Text color="secondary" variant="caption-2">
                  {[credential.accountEmail, credential.plan && `план ${credential.plan}`].filter(Boolean).join(' · ') || 'аккаунт ChatGPT'}
                  {credential.lastUsedAt ? ` · последний запуск ${formatRelativeTime(credential.lastUsedAt)}` : ''}
                </Text>
                {credential.authFailedAt ? (
                  <>
                    <Label theme="danger">Вход не работает · {formatRelativeTime(credential.authFailedAt)}</Label>
                    <Text color="secondary" variant="caption-2">
                      {credential.authFailedReason ?? 'Codex не смог войти'} — войдите заново и нажмите «Заменить».
                    </Text>
                  </>
                ) : credential.leaseUntil ? (
                  <Label theme="info">Занят: {credential.leaseHolder ?? 'запуск'}</Label>
                ) : (
                  <Label theme="success">Свободен</Label>
                )}
              </div>
              <Button view="outlined" size="s" aria-label={`Заменить вход: ${credential.name}`} onClick={() => setPendingReplace(credential)}>
                Заменить
              </Button>
              <Button view="flat-danger" size="s" aria-label={`Удалить вход: ${credential.name}`} onClick={() => setPendingDelete(credential)}>
                <Icon data={TrashBin} size={16} />
              </Button>
            </li>
          ))}
        </ul>
      )}

      <TextInput
        value={name}
        onUpdate={setName}
        placeholder="Название (например, личный ChatGPT Plus)"
        controlProps={{ 'aria-label': 'Название входа Codex' }}
      />
      <TextArea
        value={authJson}
        onUpdate={setAuthJson}
        minRows={3}
        maxRows={6}
        placeholder="Содержимое auth.json"
        controlProps={{ 'aria-label': 'auth.json входа Codex' }}
      />
      <div className={styles.secretRow}>
        <input
          ref={fileInput}
          type="file"
          accept=".json,application/json"
          hidden
          aria-label="Файл auth.json"
          onChange={(event) => {
            void readFile(event.target.files?.[0], setAuthJson, setError);
            event.target.value = '';
          }}
        />
        <Button view="outlined" onClick={() => fileInput.current?.click()}>
          Выбрать файл…
        </Button>
        <Button view="normal" loading={isCreating} disabled={!name.trim() || !authJson.trim()} onClick={() => void handleCreate()}>
          Добавить вход
        </Button>
      </div>

      {error && <Alert theme="danger" view="filled" message={error} />}

      <Dialog open={pendingReplace !== null} onClose={closeReplace} maxWidth="s" aria-labelledby="replace-codex-credential-title">
        <Dialog.Header caption="Заменить вход Codex" id="replace-codex-credential-title" />
        <Dialog.Body>
          <Text color="secondary">Новый auth.json для «{pendingReplace?.name}». Отметка «не работает» снимется.</Text>
          <TextArea
            value={replaceJson}
            onUpdate={setReplaceJson}
            minRows={3}
            maxRows={6}
            placeholder="Содержимое auth.json"
            controlProps={{ 'aria-label': 'Новый auth.json' }}
          />
          {replaceError && <Alert theme="danger" view="filled" message={replaceError} />}
        </Dialog.Body>
        <Dialog.Footer
          loading={isReplacing}
          textButtonCancel="Отмена"
          textButtonApply="Сохранить"
          propsButtonApply={{ disabled: !replaceJson.trim() }}
          onClickButtonCancel={closeReplace}
          onClickButtonApply={() => void handleReplace()}
        />
      </Dialog>

      <Dialog open={pendingDelete !== null} onClose={() => setPendingDelete(null)} maxWidth="s" aria-labelledby="delete-codex-credential-title">
        <Dialog.Header caption="Удалить вход Codex?" id="delete-codex-credential-title" />
        <Dialog.Body>
          <Text color="secondary">Вход «{pendingDelete?.name}» будет удалён из bridge. Сам аккаунт ChatGPT это не затрагивает.</Text>
        </Dialog.Body>
        <Dialog.Footer
          preset="danger"
          textButtonCancel="Отмена"
          textButtonApply="Удалить"
          onClickButtonCancel={() => setPendingDelete(null)}
          onClickButtonApply={() => {
            const target = pendingDelete;
            setPendingDelete(null);
            if (target) void handleDelete(target);
          }}
        />
      </Dialog>
    </Card>
  );
}
