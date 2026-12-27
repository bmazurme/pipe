import { lazy } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';

import { AppLayout } from './app/layout/AppLayout';
import { AuthProvider } from './app/providers/AuthProvider';
import { StepUpProvider } from './app/providers/StepUpProvider';
import { AppThemeProvider } from './app/providers/ThemeProvider';
import { LoginPage } from './pages/LoginPage';
import { OAuthErrorPage } from './pages/OAuthErrorPage';
import { OwnerOnlyPage } from './widgets/OwnerOnly';
import { RequireAuth } from './widgets/RequireAuth';

// The authenticated pages carry the heavy dependencies — the calendar pulls in
// @gravity-ui/date-components, Storage pulls in the zip encoder — and none of
// them is needed to paint the login screen or the shell. Split per route so a
// cold load ships the shell plus one page instead of the whole app. Login and
// the OAuth error page stay eager: they are the first paint for a signed-out
// visitor, and a chunk request there would just delay it.
const HomePage = lazy(() =>
  import('./pages/HomePage').then((m) => ({ default: m.HomePage })),
);
const ProfilePage = lazy(() =>
  import('./pages/ProfilePage').then((m) => ({ default: m.ProfilePage })),
);
const StoragePage = lazy(() =>
  import('./pages/StoragePage').then((m) => ({ default: m.StoragePage })),
);
const QuestionsPage = lazy(() =>
  import('./pages/QuestionsPage').then((m) => ({ default: m.QuestionsPage })),
);
const ContextPage = lazy(() =>
  import('./pages/ContextPage').then((m) => ({ default: m.ContextPage })),
);
const UsagePage = lazy(() =>
  import('./pages/UsagePage').then((m) => ({ default: m.UsagePage })),
);
const InboxPage = lazy(() =>
  import('./pages/InboxPage').then((m) => ({ default: m.InboxPage })),
);
const BoardsPage = lazy(() =>
  import('./pages/BoardsPage').then((m) => ({ default: m.BoardsPage })),
);
const DashboardPage = lazy(() =>
  import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage })),
);
const ImprovePage = lazy(() =>
  import('./pages/ImprovePage').then((m) => ({ default: m.ImprovePage })),
);
const KeysPage = lazy(() =>
  import('./pages/KeysPage').then((m) => ({ default: m.KeysPage })),
);
const PurgePage = lazy(() =>
  import('./pages/PurgePage').then((m) => ({ default: m.PurgePage })),
);
const ReportsPage = lazy(() =>
  import('./pages/ReportsPage').then((m) => ({ default: m.ReportsPage })),
);
const TasksPage = lazy(() =>
  import('./pages/TasksPage').then((m) => ({ default: m.TasksPage })),
);
const SecretsPage = lazy(() =>
  import('./pages/SecretsPage').then((m) => ({ default: m.SecretsPage })),
);
const TimePage = lazy(() =>
  import('./pages/TimePage').then((m) => ({ default: m.TimePage })),
);
const WorkerPage = lazy(() =>
  import('./pages/WorkerPage').then((m) => ({ default: m.WorkerPage })),
);
const ChatPage = lazy(() =>
  import('./pages/ChatPage').then((m) => ({ default: m.ChatPage })),
);
const VpnPage = lazy(() =>
  import('./pages/VpnPage').then((m) => ({ default: m.VpnPage })),
);
const LabPage = lazy(() =>
  import('./pages/LabPage').then((m) => ({ default: m.LabPage })),
);
const PromoPage = lazy(() =>
  import('./pages/PromoPage').then((m) => ({ default: m.PromoPage })),
);
const IncomePage = lazy(() =>
  import('./pages/IncomePage').then((m) => ({ default: m.IncomePage })),
);
const VectorPage = lazy(() =>
  import('./pages/VectorPage').then((m) => ({ default: m.VectorPage })),
);
const RagPage = lazy(() =>
  import('./pages/RagPage').then((m) => ({ default: m.RagPage })),
);
const NotFoundPage = lazy(() =>
  import('./pages/NotFoundPage').then((m) => ({ default: m.NotFoundPage })),
);

export function App() {
  return (
    <AppThemeProvider>
      <BrowserRouter>
        <AuthProvider>
          <StepUpProvider />
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/oauth-error" element={<OAuthErrorPage />} />
            <Route element={<RequireAuth />}>
              <Route element={<AppLayout />}>
                <Route path="/" element={<HomePage />} />
                <Route
                  path="/dashboard"
                  element={
                    <OwnerOnlyPage title="Дашборд">
                      <DashboardPage />
                    </OwnerOnlyPage>
                  }
                />
                <Route
                  path="/usage"
                  element={
                    <OwnerOnlyPage title="Расходы">
                      <UsagePage />
                    </OwnerOnlyPage>
                  }
                />
                <Route
                  path="/inbox"
                  element={
                    <OwnerOnlyPage title="Решения">
                      <InboxPage />
                    </OwnerOnlyPage>
                  }
                />
                <Route
                  path="/boards"
                  element={
                    <OwnerOnlyPage title="Платы">
                      <BoardsPage />
                    </OwnerOnlyPage>
                  }
                />
                <Route path="/profile" element={<ProfilePage />} />
                <Route path="/storage" element={<StoragePage />} />
                <Route path="/purge" element={<PurgePage />} />
                <Route path="/reports" element={<ReportsPage />} />
                <Route
                  path="/improve"
                  element={
                    <OwnerOnlyPage title="Improve">
                      <ImprovePage />
                    </OwnerOnlyPage>
                  }
                />
                <Route path="/context" element={<ContextPage />} />
                <Route path="/questions" element={<QuestionsPage />} />
                <Route path="/keys" element={<KeysPage />} />
                <Route path="/secrets" element={<SecretsPage />} />
                <Route path="/tasks" element={<TasksPage />} />
                <Route path="/time" element={<TimePage />} />
                <Route path="/worker" element={<WorkerPage />} />
                <Route path="/chat" element={<ChatPage />} />
                <Route
                  path="/vpn"
                  element={
                    <OwnerOnlyPage title="VPN">
                      <VpnPage />
                    </OwnerOnlyPage>
                  }
                />
                <Route path="/lab" element={<LabPage />} />
                <Route
                  path="/promo"
                  element={
                    <OwnerOnlyPage title="Промо">
                      <PromoPage />
                    </OwnerOnlyPage>
                  }
                />
                <Route
                  path="/vector"
                  element={
                    <OwnerOnlyPage title="Vector">
                      <VectorPage />
                    </OwnerOnlyPage>
                  }
                />
                <Route
                  path="/income"
                  element={
                    <OwnerOnlyPage title="Доход">
                      <IncomePage />
                    </OwnerOnlyPage>
                  }
                />
                <Route path="/rag" element={<RagPage />} />
                <Route path="*" element={<NotFoundPage />} />
              </Route>
            </Route>
          </Routes>
        </AuthProvider>
      </BrowserRouter>
    </AppThemeProvider>
  );
}
