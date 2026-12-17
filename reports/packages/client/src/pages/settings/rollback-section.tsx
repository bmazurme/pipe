import { Button, Text, useToaster } from '@gravity-ui/uikit';

import { useGetUpdateStatusQuery, useRollbackUpdateMutation } from '../../store/api';
import { describeError } from '../../utils/describe-error';
import { ROLLBACK_CONFIRM } from '../../components/update-banner/rollback-confirm';

import style from './settings.module.css';

// «Back to the previous version»: shown only when an update has been made on this install; the button is live while its backup is whole.
function RollbackSection() {
  const toaster = useToaster();
  const { data: status } = useGetUpdateStatusQuery();
  const [rollback, { isLoading }] = useRollbackUpdateMutation({ fixedCacheKey: 'rollback-update' });
  const info = status?.rollback;

  if (!info) return null;

  const handleRollback = async () => {
    if (!window.confirm(ROLLBACK_CONFIRM)) return;

    try {
      await rollback().unwrap();
    } catch (error) {
      toaster.add({ name: 'rollback-error', theme: 'danger', title: 'Не удалось вернуться на прошлую версию', content: describeError(error, 'Неизвестная ошибка') });
    }
  };

  return (
    <section className={style.section}>
      <Text variant="subheader-2">Прошлая версия</Text>
      <Text as="p" color="secondary">
        {info.available
          ? `Последнее обновление можно отменить: вернётся ${info.toVersion ?? 'прежняя версия'}${info.updatedAt ? ` (обновлялись ${new Date(info.updatedAt).toLocaleString('ru-RU')})` : ''}. Настройки и .env не тронутся.`
          : `Вернуться нельзя: ${info.reason ?? 'копия прежней версии недоступна'}`}
      </Text>
      <Button view="outlined-danger" size="m" disabled={!info.available} loading={isLoading} onClick={() => void handleRollback()}>
        Вернуться на прошлую версию
      </Button>
    </section>
  );
}

export default RollbackSection;
