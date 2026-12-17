import { useState } from 'react';
import { Button, Text, TextInput, useToaster } from '@gravity-ui/uikit';

import { settingsSelector, setSettings, type SettingsState } from '../../store';
import { useSetSettingsMutation } from '../../store/api';
import { useAppDispatch, useAppSelector } from '../../hooks';
import { describeError } from '../../utils/describe-error';
import ConnectionCheckPanel from '../settings/connection-check-panel';
import { Field } from '../settings/field';
import { useConnectionChecks } from '../settings/use-connection-checks';

import style from './gitlab.module.css';

// http(s) address or nothing: the same rule as the Settings page.
function urlProblem(value: string): string | undefined {
  const trimmed = value.trim();

  if (!trimmed) return undefined;

  try {
    const { protocol } = new URL(trimmed);

    return protocol === 'http:' || protocol === 'https:' ? undefined : 'Адрес должен начинаться с http:// или https://';
  } catch {
    return 'Это не похоже на адрес: ожидается вид https://хост/api/v4';
  }
}

// The two settings this page cannot work without — the GitLab address and token — so they are changed where they are needed. They are the
// same settings as on the Settings page (one source: the server's settings.json), saved through the same endpoint.
function GitlabConnectionSection() {
  const dispatch = useAppDispatch();
  const toaster = useToaster();
  const settings = useAppSelector(settingsSelector);
  const [form, setForm] = useState<SettingsState>(settings);
  const [synced, setSynced] = useState(settings);
  const [save, { isLoading }] = useSetSettingsMutation();
  const checks = useConnectionChecks(form);

  if (settings !== synced) {
    setSynced(settings);
    setForm(settings);
  }

  const problem = urlProblem(form.gitlabUrl ?? '');
  const isDirty = form.gitlabUrl !== settings.gitlabUrl || form.privateToken !== settings.privateToken;

  const handleSave = async () => {
    try {
      const saved = await save(form).unwrap();

      dispatch(setSettings(saved));
      toaster.add({ name: 'gitlab-connection-saved', theme: 'success', title: 'Подключение к GitLab сохранено', autoHiding: 3000 });
    } catch (error) {
      toaster.add({ name: 'gitlab-connection-error', theme: 'danger', title: 'Не удалось сохранить', content: describeError(error), isClosable: true });
    }
  };

  return (
    <section className={style.section}>
      <div className={style.sectionHead}>
        <Text variant="subheader-2">Подключение к GitLab</Text>
        <Text variant="caption-2" color="secondary">
          Токену нужны права api (создание и изменение milestones) и роль в группе не ниже Developer
        </Text>
      </div>
      <div className={style.card}>
        <Field label="GitLab URL" error={problem}>
          {(id) => (
            <TextInput
              id={id}
              placeholder="https://gitlab.com/api/v4"
              value={form.gitlabUrl ?? ''}
              onUpdate={(gitlabUrl) => setForm((prev) => ({ ...prev, gitlabUrl }))}
              autoComplete="off"
              validationState={problem ? 'invalid' : undefined}
            />
          )}
        </Field>
        <Field label="Токен доступа" hint="Personal access token со scope api">
          {(id) => (
            <TextInput
              id={id}
              type="password"
              value={form.privateToken ?? ''}
              onUpdate={(privateToken) => setForm((prev) => ({ ...prev, privateToken }))}
              autoComplete="off"
            />
          )}
        </Field>
        <div className={style.row}>
          <Button view="action" size="m" loading={isLoading} disabled={!isDirty || Boolean(problem)} onClick={() => void handleSave()}>
            Сохранить
          </Button>
        </div>
        <ConnectionCheckPanel
          label="GitLab"
          state={checks.stateOf('gitlab')}
          onRun={() => void checks.run('gitlab')}
          disabledReason={!(form.gitlabUrl ?? '').trim() || !form.privateToken ? 'Укажите URL и токен' : problem}
        />
      </div>
    </section>
  );
}

export default GitlabConnectionSection;
