import { createApi } from '@reduxjs/toolkit/query/react';

import baseQuery from '../../base-query-with-reauth';

const vectorApi = createApi({
  reducerPath: 'vectorApi',
  baseQuery,
  tagTypes: ['VectorOverview', 'VectorEvidence', 'VectorBacktest'],
  endpoints: () => ({}),
});

export default vectorApi;
