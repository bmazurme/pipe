import { useState } from 'react';
import { Alert, Dialog, DialogBody, DialogFooter, DialogHeader, Select, TextInput } from '@gravity-ui/uikit';

import style from '../subscription.module.css';

export type ManualForm = { gitlabProjectId: string; title: string; description: string };

const EMPTY_FORM: ManualForm = { gitlabProjectId: '', title: '', description: '' };

type Props = {
  open: boolean;
  /** The tracked repositories a parcel can be made for. */
  projects: string[];
  onClose: () => void;
  /** Resolves with the reason it failed, or null once the parcel was created. */
  onCreate: (form: ManualForm) => Promise<string | null>;
};

// A parcel made by hand. What the person typed is cleared only once the parcel exists: a failed attempt leaves the form
// as it was, with the reason above the button, so the text can be corrected and sent again — and closing the dialog
// without sending does not throw it away either.
function ManualDialog({ open, projects, onClose, onCreate }: Props) {
  const [form, setForm] = useState<ManualForm>(EMPTY_FORM);
  const [error, setError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);

  const edit = (patch: Partial<ManualForm>) => {
    setForm((prev) => ({ ...prev, ...patch }));
    // What was wrong is being corrected: the old reason no longer describes what is on the screen.
    setError(null);
  };

  const handleCreate = async () => {
    if (!form.gitlabProjectId || !form.title || isCreating) return;

    setIsCreating(true);
    setError(null);

    try {
      const failure = await onCreate(form);

      if (failure === null) {
        setForm(EMPTY_FORM);
      } else {
        setError(failure);
      }
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose}>
      <DialogHeader caption="Создать посылку вручную" />
      <DialogBody>
        <div className={style.publishForm}>
          <Select
            placeholder="Отслеживаемый репозиторий"
            value={form.gitlabProjectId ? [form.gitlabProjectId] : []}
            onUpdate={([gitlabProjectId]) => edit({ gitlabProjectId: gitlabProjectId ?? '' })}
            options={projects.map((project) => ({ value: project, content: project }))}
            width="max"
          />
          <TextInput label="Заголовок" value={form.title} onUpdate={(title) => edit({ title })} />
          <textarea
            aria-label="Описание"
            className={style.templateBody}
            placeholder="Описание"
            value={form.description}
            onChange={(event) => edit({ description: event.target.value })}
          />
          {error && (
            <Alert
              theme="danger"
              view="filled"
              title="Не удалось создать посылку"
              message={`${error}. Введённый текст сохранён — исправьте его и нажмите «Создать» ещё раз.`}
            />
          )}
        </div>
      </DialogBody>
      <DialogFooter
        onClickButtonCancel={onClose}
        onClickButtonApply={() => void handleCreate()}
        textButtonApply={error ? 'Повторить' : 'Создать'}
        textButtonCancel="Отмена"
        propsButtonApply={{ disabled: !form.gitlabProjectId || !form.title, loading: isCreating }}
      />
    </Dialog>
  );
}

export default ManualDialog;
