import { useState } from 'react';
import { Alert, Button } from '@gravity-ui/uikit';
import type { UndertimeType } from '@reports/shared';

import { useLazyGetMonthLogQuery } from '../../store/api';
import { describeError } from '../../utils/describe-error';
import { exportMonthLog } from '../../utils/export-month-log';

// «Выгрузить месяц»: what was actually logged in GitLab this month, by day and by task, as a spreadsheet — to hand in, or to check against the norm.
// Reads only; the file is made here, from what the server answers.
export default function MonthLogExport({ year, month, undertime }: { year: string; month: string; undertime: UndertimeType }) {
  const [load, { isFetching }] = useLazyGetMonthLogQuery();
  const [failure, setFailure] = useState<string | null>(null);

  const run = async () => {
    setFailure(null);

    try {
      const log = await load({ year, month }).unwrap();

      await exportMonthLog(log, undertime);
    } catch (error) {
      setFailure(describeError(error, 'Не удалось выгрузить месяц'));
    }
  };

  return (
    <>
      <Button size="s" view="flat" loading={isFetching} onClick={run}>
        Выгрузить месяц
      </Button>
      {failure && <Alert theme="danger" title="Выгрузка не удалась" message={failure} />}
    </>
  );
}
