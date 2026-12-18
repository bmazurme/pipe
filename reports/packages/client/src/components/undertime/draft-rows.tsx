import { Checkbox, Text, TextInput } from '@gravity-ui/uikit';

import { type DraftRow, itemKey, itemName } from './draft-format';
import { parseHours } from './parse-hours';
import style from './undertime.module.css';

type Props = {
  rows: DraftRow[];
  onChange: (index: number, change: Partial<DraftRow>) => void;
  /** What the list is called, and what the hours field says before the item (a month shows several days, so the day is part of it). */
  listLabel: string;
  hoursLabel: string;
};

// The suggested lines of one day: take a line out, change its hours. What is typed is checked as it is typed; nothing is sent from here.
export function DraftRows({ rows, onChange, listLabel, hoursLabel }: Props) {
  return (
    <ul className={style.draftList} aria-label={listLabel}>
      {rows.map((row, index) => (
        <li key={itemKey(row.item)} className={style.draftRow}>
          <Checkbox checked={row.checked} onUpdate={(checked) => onChange(index, { checked })} content={itemName(row.item)} />
          <TextInput
            size="s"
            className={style.hours}
            value={row.text}
            disabled={!row.checked}
            onUpdate={(text) => onChange(index, { text })}
            validationState={row.checked && parseHours(row.text) === null ? 'invalid' : undefined}
            controlProps={{ 'aria-label': `${hoursLabel}: ${itemName(row.item)}`, inputMode: 'decimal' }}
          />
          <Text color="secondary" variant="caption-2" className={style.reasons}>
            {row.item.reasons.join(', ')}
          </Text>
        </li>
      ))}
    </ul>
  );
}
