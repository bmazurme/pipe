import { configureStore } from '@reduxjs/toolkit';
import { setupListeners } from '@reduxjs/toolkit/query';

import {
  apiKeysApi,
  boardsApi,
  promoApi,
  vectorApi,
  incomeApi,
  authApi,
  chatApi,
  contextApi,
  dashboardApi,
  improveApi,
  inboxApi,
  usageApi,
  labApi,
  logsApi,
  purgeApi,
  questionsApi,
  reportsReleaseApi,
  reportsSettingsApi,
  secretsApi,
  sessionsApi,
  storageApi,
  tasksApi,
  timeApi,
  usersApi,
  vpnApi,
  workerApi,
} from './api';
import authReducer from './slices/auth-slice';
import apiKeysReducer from './slices/api-keys-slice';
import purgeReducer from './slices/purge-slice';
import sessionsReducer from './slices/sessions-slice';
import storageReducer from './slices/storage-slice';
import timeReducer from './slices/time-slice';
import usersReducer from './slices/users-slice';

export * from './api';
export * from './slices';

export const store = configureStore({
  reducer: {
    auth: authReducer,
    users: usersReducer,
    storage: storageReducer,
    purge: purgeReducer,
    sessions: sessionsReducer,
    apiKeys: apiKeysReducer,
    time: timeReducer,
    [authApi.reducerPath]: authApi.reducer,
    [usersApi.reducerPath]: usersApi.reducer,
    [storageApi.reducerPath]: storageApi.reducer,
    [tasksApi.reducerPath]: tasksApi.reducer,
    [purgeApi.reducerPath]: purgeApi.reducer,
    [reportsReleaseApi.reducerPath]: reportsReleaseApi.reducer,
    [reportsSettingsApi.reducerPath]: reportsSettingsApi.reducer,
    [secretsApi.reducerPath]: secretsApi.reducer,
    [sessionsApi.reducerPath]: sessionsApi.reducer,
    [apiKeysApi.reducerPath]: apiKeysApi.reducer,
    [timeApi.reducerPath]: timeApi.reducer,
    [workerApi.reducerPath]: workerApi.reducer,
    [chatApi.reducerPath]: chatApi.reducer,
    [vpnApi.reducerPath]: vpnApi.reducer,
    [logsApi.reducerPath]: logsApi.reducer,
    [improveApi.reducerPath]: improveApi.reducer,
    [labApi.reducerPath]: labApi.reducer,
    [boardsApi.reducerPath]: boardsApi.reducer,
    [promoApi.reducerPath]: promoApi.reducer,
    [vectorApi.reducerPath]: vectorApi.reducer,
    [incomeApi.reducerPath]: incomeApi.reducer,
    [inboxApi.reducerPath]: inboxApi.reducer,
    [usageApi.reducerPath]: usageApi.reducer,
    [contextApi.reducerPath]: contextApi.reducer,
    [questionsApi.reducerPath]: questionsApi.reducer,
    [dashboardApi.reducerPath]: dashboardApi.reducer,
  },
  middleware: (getDefaultMiddleware) =>
    getDefaultMiddleware().concat(
      authApi.middleware,
      usersApi.middleware,
      storageApi.middleware,
      purgeApi.middleware,
      reportsReleaseApi.middleware,
      reportsSettingsApi.middleware,
      secretsApi.middleware,
      tasksApi.middleware,
      sessionsApi.middleware,
      apiKeysApi.middleware,
      timeApi.middleware,
      workerApi.middleware,
      chatApi.middleware,
      vpnApi.middleware,
      logsApi.middleware,
      improveApi.middleware,
      labApi.middleware,
      boardsApi.middleware,
      promoApi.middleware,
      vectorApi.middleware,
      incomeApi.middleware,
      inboxApi.middleware,
      usageApi.middleware,
      contextApi.middleware,
      questionsApi.middleware,
      dashboardApi.middleware,
    ),
});

// Tracks window focus/visibility — without it RTK Query always treats the tab
// as focused and `skipPollingIfUnfocused` never pauses anything.
setupListeners(store.dispatch);

export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;
