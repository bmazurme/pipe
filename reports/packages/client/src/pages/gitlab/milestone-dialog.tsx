import { useState } from 'react';
import { Alert, Button, Checkbox, Dialog, DialogBody, DialogFooter, DialogHeader, Text, TextArea, TextInput } from '@gravity-ui/uikit';
import type { GitlabMilestoneType } from '@reports/shared';

import { emptyMilestoneForm, milestoneFormProblem, type MilestoneForm } from './milestones-utils';

import style from './gitlab.module.css';

type Props = {
  // The milestone being edited; null = a new one.
  milestone: GitlabMilestoneType | null;
  open: boolean;
  saving: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (form: MilestoneForm) => void;
};

const formOf = (milestone: GitlabMilestoneType | null): MilestoneForm => (milestone
  ? {
    title: milestone.title,
    description: milestone.description,
    startDate: milestone.startDate ?? '',
    dueDate: milestone.dueDate ?? '',
    closed: milestone.state === 'closed',
  }
  : emptyMilestoneForm);

// Create or edit one group milestone. Remounted (by `key`) for every milestone, so a form never carries the previous one's values.
function MilestoneDialog({ milestone, open, saving, error, onClose, onSubmit }: Props) {
  const [form, setForm] = useState<MilestoneForm>(() => formOf(milestone));
  const problem = milestoneFormProblem(form);
  const update = (patch: Partial<MilestoneForm>) => setForm((prev) => ({ ...prev, ...patch }));

  return (
    <Dialog open={open} onClose={() => !saving && onClose()} aria-labelledby="milestone-dialog-title">
      <DialogHeader caption={milestone ? 'Изменить milestone' : 'Новый milestone'} id="milestone-dialog-title" />
      <DialogBody>
        <form
          className={style.dialogBody}
          onSubmit={(event) => {
            event.preventDefault();

            if (!problem && !saving) onSubmit(form);
          }}
        >
          <div className={style.field}>
            <label htmlFor="milestone-title" className={style.fieldLabel}>Название</label>
            <TextInput id="milestone-title" value={form.title} onUpdate={(title) => update({ title })} autoFocus autoComplete="off" />
          </div>
          <div className={style.dates}>
            <div className={style.field}>
              <label htmlFor="milestone-start" className={style.fieldLabel}>Дата начала</label>
              <input id="milestone-start" type="date" className={style.dateInput} value={form.startDate} onChange={(event) => update({ startDate: event.target.value })} />
            </div>
            <div className={style.field}>
              <label htmlFor="milestone-due" className={style.fieldLabel}>Дата окончания</label>
              <input id="milestone-due" type="date" className={style.dateInput} value={form.dueDate} onChange={(event) => update({ dueDate: event.target.value })} />
            </div>
          </div>
          <div className={style.field}>
            <label htmlFor="milestone-description" className={style.fieldLabel}>Описание</label>
            <TextArea id="milestone-description" value={form.description} onUpdate={(description) => update({ description })} minRows={3} />
          </div>
          {milestone && (
            <Checkbox checked={form.closed} onUpdate={(closed) => update({ closed })}>
              Закрыт
            </Checkbox>
          )}
          {problem && form.title !== '' && <Text variant="caption-2" color="danger">{problem}</Text>}
          {error && <Alert theme="danger" message={error} />}
          <button type="submit" hidden />
        </form>
      </DialogBody>
      <DialogFooter
        onClickButtonCancel={onClose}
        textButtonCancel="Отмена"
        renderButtons={(buttonCancel) => (
          <>
            {buttonCancel}
            <Button view="action" size="l" loading={saving} disabled={Boolean(problem)} onClick={() => onSubmit(form)}>
              {milestone ? 'Сохранить' : 'Создать'}
            </Button>
          </>
        )}
      />
    </Dialog>
  );
}

export default MilestoneDialog;
