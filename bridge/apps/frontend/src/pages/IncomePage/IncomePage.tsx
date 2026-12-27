import { Alert, Skeleton, Tab, TabList, TabPanel, TabProvider } from '@gravity-ui/uikit';

import { useTabParam } from '../../shared/hooks/useTabParam';
import { describeApiError, useGetIncomeOverviewQuery } from '../../store/api';
import { PageHeader } from '../../widgets/PageHeader';
import { ContextTab } from './ContextTab';
import { DictionaryTab } from './DictionaryTab';
import { SettingsTab } from './SettingsTab';
import styles from './IncomePage.module.css';

const TABS = ['context', 'dictionary', 'settings'] as const;

// Income (INCOME-PLAN.md): ways to earn by the owner's profile. Stage 1 — the module's context (rules), its own dictionary for anonymising everything sent
// to a model, and the settings. Ideas, the market and grants come with the next stages.
export function IncomePage() {
  const [activeTab, setActiveTab] = useTabParam(TABS, 'context');
  const overview = useGetIncomeOverviewQuery();

  return (
    <div className={styles.page}>
      <PageHeader
        title="Доход"
        description="Идеи стартапов и продажа своего по вашему профилю, динамика рынка и гранты. Всё, что уходит в модель, сначала обезличивается словарём модуля."
      />

      <TabProvider value={activeTab} onUpdate={setActiveTab}>
        <TabList>
          <Tab value="context">Контекст</Tab>
          <Tab value="dictionary">Словарь</Tab>
          <Tab value="settings">Настройки</Tab>
        </TabList>

        {overview.isLoading && <Skeleton style={{ height: 200, marginTop: 16 }} />}
        {!overview.isLoading && (overview.error || !overview.data) && (
          <Alert theme="danger" view="filled" title="Не удалось загрузить модуль «Доход»" message={describeApiError(overview.error)} />
        )}

        {overview.data && (
          <>
            <TabPanel value="context">{activeTab === 'context' && <ContextTab notes={overview.data.notes} />}</TabPanel>
            <TabPanel value="dictionary">{activeTab === 'dictionary' && <DictionaryTab dictionary={overview.data.dictionary} />}</TabPanel>
            <TabPanel value="settings">{activeTab === 'settings' && <SettingsTab overview={overview.data} />}</TabPanel>
          </>
        )}
      </TabProvider>
    </div>
  );
}
