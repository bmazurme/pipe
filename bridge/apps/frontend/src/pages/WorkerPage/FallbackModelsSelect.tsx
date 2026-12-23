import { Select } from '@gravity-ui/uikit';

import { MODEL_OPTIONS } from './constants';

/** How many spare models one run may name (the same limit as bridge's). */
export const MAX_FALLBACK_MODELS = 3;

interface FallbackModelsSelectProps {
  /** The chosen spare models, in the order they will be tried. */
  value: string[];
  onChange: (value: string[]) => void;
  /** The model the work itself runs on: it is no spare for itself, so it is not offered. */
  executorModel?: string | null;
}

/**
 * «Запасные модели»: when the model of the run cannot go on because its provider refused or ran out (a limit, no credit, a rejected key),
 * the next one in the list takes the task over as a new run. They are tried in the order they were chosen. A model of the owner's own server
 * needs a key of its own and is not offered; nothing chosen = the run behaves as it always did.
 */
export function FallbackModelsSelect({ value, onChange, executorModel }: FallbackModelsSelectProps) {
  const full = value.length >= MAX_FALLBACK_MODELS;
  const options = MODEL_OPTIONS.filter((option) => option.value !== 'custom').map((option) => ({
    ...option,
    disabled: option.value === executorModel || (full && !value.includes(option.value)),
  }));

  return (
    <Select
      label="Запасные модели"
      aria-label="Запасные модели"
      multiple
      placeholder="Без запасных"
      value={value}
      onUpdate={onChange}
      options={options}
      width="max"
    />
  );
}
