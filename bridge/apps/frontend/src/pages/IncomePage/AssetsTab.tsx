import { useEffect, useState } from 'react';
import { Alert, Button, Card, Label, Select, Text, TextArea, TextInput } from '@gravity-ui/uikit';

import {
  describeApiError,
  type IncomeAsset,
  type IncomeImportResult,
  useAddIncomeAssetMutation,
  useImportIncomeAssetsMutation,
  useRemoveIncomeAssetMutation,
  useUpdateIncomeAssetMutation,
  useUpdateIncomeSettingsMutation,
} from '../../store/api';
import styles from './IncomePage.module.css';

const KIND_TITLES: Record<IncomeAsset['kind'], string> = {
  project: 'проект',
  product: 'продукт',
  model: 'модели / CAD',
  service: 'услуга',
  content: 'контент',
  other: 'другое',
};

const STATUS_TITLES: Record<IncomeAsset['status'], string> = {
  active: 'есть',
  idea: 'задумка',
  archived: 'в архиве',
};

const KIND_OPTIONS = Object.entries(KIND_TITLES).map(([value, content]) => ({ value, content }));
const STATUS_OPTIONS = Object.entries(STATUS_TITLES).map(([value, content]) => ({ value, content }));

function importLine(result: IncomeImportResult): string {
  return result.error ? `${result.login}: ${result.error}` : `${result.login}: добавлено ${result.added}, уже было ${result.known}`;
}

// What the owner already has that could earn (INCOME-PLAN.md §11): ideas and «selling your own» start from this list. By hand, or from the public
// repositories of the accounts below; an import only adds what is not in the list yet, the owner's own descriptions stay.
export function AssetsTab({ assets, githubLogins }: { assets: IncomeAsset[]; githubLogins: string[] }) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<IncomeAsset['kind']>('product');
  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  const [logins, setLogins] = useState(githubLogins.join(', '));
  const [addAsset, adding] = useAddIncomeAssetMutation();
  const [updateAsset, updating] = useUpdateIncomeAssetMutation();
  const [removeAsset, removing] = useRemoveIncomeAssetMutation();
  const [importAssets, importing] = useImportIncomeAssetsMutation();
  const [saveSettings, savingLogins] = useUpdateIncomeSettingsMutation();
  const error = adding.error ?? updating.error ?? removing.error ?? importing.error ?? savingLogins.error;

  useEffect(() => setLogins(githubLogins.join(', ')), [githubLogins]);

  const parsedLogins = logins
    .split(/[\s,]+/)
    .map((login) => login.trim())
    .filter(Boolean);

  const submit = async () => {
    try {
      await addAsset({ name: name.trim(), kind, url: url.trim() || null, description: description.trim() }).unwrap();
      setName('');
      setUrl('');
      setDescription('');
    } catch {
      // Shown from the mutation's own error below.
    }
  };

  return (
    <div className={styles.stack}>
      <Card className={styles.card}>
        <Text variant="subheader-2">Что у вас уже есть</Text>
        <Text color="secondary">Проекты, продукты, CAD-модели, услуги, контент — с этого списка начинаются идеи и «продажа своего».</Text>
        <div className={styles.row}>
          <TextInput
            className={styles.grow}
            value={name}
            onUpdate={setName}
            placeholder="Название"
            controlProps={{ 'aria-label': 'Название', maxLength: 200 }}
          />
          <Select value={[kind]} onUpdate={([value]) => setKind(value as IncomeAsset['kind'])} options={KIND_OPTIONS} aria-label="Вид" width={160} />
          <TextInput
            className={styles.grow}
            value={url}
            onUpdate={setUrl}
            placeholder="https://… (необязательно)"
            controlProps={{ 'aria-label': 'Ссылка', maxLength: 500 }}
          />
        </div>
        <TextArea
          value={description}
          onUpdate={setDescription}
          minRows={2}
          maxRows={6}
          placeholder="Коротко: что это и для кого"
          controlProps={{ 'aria-label': 'Описание', maxLength: 2000 }}
        />
        <div className={styles.row}>
          <Button view="action" onClick={submit} loading={adding.isLoading} disabled={!name.trim()}>
            Добавить
          </Button>
        </div>
      </Card>

      <Card className={styles.card}>
        <Text variant="subheader-2">Импорт из GitHub</Text>
        <Text color="secondary">Публичные репозитории этих аккаунтов (без форков и архивных). Уже добавленные не трогаются.</Text>
        <div className={styles.row}>
          <TextInput className={styles.grow} value={logins} onUpdate={setLogins} controlProps={{ 'aria-label': 'Аккаунты GitHub' }} />
          <Button
            onClick={() => saveSettings({ githubLogins: parsedLogins })}
            loading={savingLogins.isLoading}
            disabled={parsedLogins.join(',') === githubLogins.join(',')}
          >
            Сохранить аккаунты
          </Button>
          <Button view="action" onClick={() => importAssets()} loading={importing.isLoading} disabled={githubLogins.length === 0}>
            Импортировать
          </Button>
        </div>
        {importing.data && (
          <ul className={styles.plainList} aria-label="Итог импорта">
            {importing.data.map((result) => (
              <li key={result.login}>
                <Text color={result.error ? 'danger' : 'secondary'}>{importLine(result)}</Text>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {error && <Alert theme="danger" message={describeApiError(error)} />}

      <Card className={styles.card}>
        <Text variant="subheader-2">Список ({assets.length})</Text>
        {assets.length === 0 ? (
          <Text color="secondary">Пока пусто.</Text>
        ) : (
          <ul className={styles.plainList}>
            {assets.map((asset) => (
              <li key={asset.id} className={styles.row}>
                <div className={styles.grow}>
                  <Text variant="body-2">
                    {asset.url ? (
                      <a href={asset.url} target="_blank" rel="noreferrer">
                        {asset.name}
                      </a>
                    ) : (
                      asset.name
                    )}
                  </Text>
                  {asset.description && (
                    <Text as="div" color="secondary">
                      {asset.description}
                    </Text>
                  )}
                </div>
                <Label>{KIND_TITLES[asset.kind]}</Label>
                {asset.source === 'github' && <Label theme="info">GitHub</Label>}
                <Select
                  value={[asset.status]}
                  onUpdate={([status]) => updateAsset({ id: asset.id, status: status as IncomeAsset['status'] })}
                  options={STATUS_OPTIONS}
                  aria-label={`${asset.name}: статус`}
                  width={130}
                />
                <Button view="flat-danger" size="s" aria-label={`Удалить ${asset.name}`} onClick={() => removeAsset(asset.id)}>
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
