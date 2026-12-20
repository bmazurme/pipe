import { Alert, Skeleton, Tab, TabList, TabPanel, TabProvider } from '@gravity-ui/uikit';

import { useTabParam } from '../../shared/hooks/useTabParam';
import { describeApiError, useGetVectorOverviewQuery } from '../../store/api';
import { PageHeader } from '../../widgets/PageHeader';
import { BacktestTab } from './BacktestTab';
import { DataTab } from './DataTab';
import { DirectionsTab } from './DirectionsTab';
import { ProfileTab } from './ProfileTab';
import { SettingsTab } from './SettingsTab';
import { SprintTab } from './SprintTab';
import { UploadsTab } from './UploadsTab';
import styles from './VectorPage.module.css';

const TABS = ['profile', 'directions', 'sprint', 'uploads', 'backtest', 'settings', 'data'] as const;
const POLL_MS = 60_000;

// Vector: the owner's profile of skills, the directions for the next 1/2/3 years, the weekly sprint, and the data itself (uploads, export, forgetting).
export function VectorPage() {
  const [activeTab, setActiveTab] = useTabParam(TABS, 'profile');
  const overview = useGetVectorOverviewQuery(undefined, { pollingInterval: POLL_MS, skipPollingIfUnfocused: true });

  return (
    <div className={styles.page}>
      <PageHeader
        title="Vector"
        description="Профиль навыков, направления на 1–3 года, недельные спринты и сверка прогнозов. Вопросы и подборки приходят в Telegram; здесь — всё вместе, загрузки и ваши данные."
      />

      <TabProvider value={activeTab} onUpdate={setActiveTab}>
        <TabList>
          <Tab value="profile">Профиль</Tab>
          <Tab value="directions">Направления</Tab>
          <Tab value="sprint">Спринт</Tab>
          <Tab value="uploads">Загрузки</Tab>
          <Tab value="backtest">Сверка</Tab>
          <Tab value="settings">Настройки</Tab>
          <Tab value="data">Данные</Tab>
        </TabList>

        {overview.isLoading && <Skeleton style={{ height: 200, marginTop: 16 }} />}
        {!overview.isLoading && (overview.error || !overview.data) && (
          <Alert theme="danger" view="filled" title="Не удалось загрузить Vector" message={describeApiError(overview.error)} />
        )}

        {/* Only the open tab renders: TabPanel merely hides the others with CSS. */}
        {overview.data && (
          <>
            <TabPanel value="profile">{activeTab === 'profile' && <ProfileTab overview={overview.data} />}</TabPanel>
            <TabPanel value="directions">{activeTab === 'directions' && <DirectionsTab overview={overview.data} />}</TabPanel>
            <TabPanel value="sprint">{activeTab === 'sprint' && <SprintTab overview={overview.data} />}</TabPanel>
            <TabPanel value="uploads">{activeTab === 'uploads' && <UploadsTab overview={overview.data} />}</TabPanel>
            <TabPanel value="settings">{activeTab === 'settings' && <SettingsTab overview={overview.data} />}</TabPanel>
          </>
        )}
        <TabPanel value="backtest">{activeTab === 'backtest' && <BacktestTab />}</TabPanel>
        <TabPanel value="data">{activeTab === 'data' && <DataTab />}</TabPanel>
      </TabProvider>
    </div>
  );
}
