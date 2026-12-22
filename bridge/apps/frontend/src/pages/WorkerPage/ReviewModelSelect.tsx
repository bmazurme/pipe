import { Select } from '@gravity-ui/uikit';

import { useModelOptions } from './useModelOptions';

export const NO_REVIEW = 'none';

interface ReviewModelSelectProps {
  /** The chosen reviewer in the same notation as a run's model ("sonnet", "gpt", "custom:<key id>"); null = no check. */
  value: string | null | undefined;
  onChange: (value: string | null) => void;
  /** The model the work itself runs on: the check has to be made by another one, so it is not offered. */
  executorModel?: string | null;
  /** Wider than the form's other fields when it sits alone in a card. */
  width?: 'max' | number;
  disabled?: boolean;
}

/**
 * "Модель для проверки": a second model reads the result of the run and, if it finds something, sends the work back to
 * the first one with its remarks. Nothing chosen = the run behaves as it always did. Codex and GPT (which runs through it) cannot check (it has no
 * read-only mode), and the model that did the work cannot check itself.
 */
export function ReviewModelSelect({ value, onChange, executorModel, width = 'max', disabled }: ReviewModelSelectProps) {
  const { options } = useModelOptions();
  const offered = options
    // GPT runs through Codex, so it cannot check either.
    .filter((option) => option.value !== 'codex' && option.value !== 'gpt')
    .map((option) => ({ ...option, disabled: option.value === executorModel }));

  return (
    <Select
      label="Модель для проверки"
      aria-label="Модель для проверки"
      value={[value ?? NO_REVIEW]}
      onUpdate={([next]) => onChange(next && next !== NO_REVIEW ? next : null)}
      options={[{ value: NO_REVIEW, content: 'Без проверки' }, ...offered]}
      width={width}
      disabled={disabled}
    />
  );
}
