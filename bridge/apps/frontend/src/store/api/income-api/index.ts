import { createApi } from '@reduxjs/toolkit/query/react';

import baseQuery from '../../base-query-with-reauth';

const incomeApi = createApi({
  reducerPath: 'incomeApi',
  baseQuery,
  tagTypes: ['IncomeOverview', 'IncomeProfile', 'IncomeIdeas', 'IncomeGrants', 'IncomeMarket'],
  endpoints: () => ({}),
});

export default incomeApi;
