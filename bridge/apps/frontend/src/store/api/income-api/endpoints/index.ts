import type { components } from '@pipe/protocol/bridge-api-types';
import incomeApi from '..';

type Schemas = components['schemas'];

export type IncomeOverview = Schemas['IncomeOverviewDto'];
export type IncomeSettings = Schemas['IncomeSettingsDto'];
export type IncomeSettingsPatch = Schemas['UpdateIncomeSettingsDto'];
export type IncomeTerm = Schemas['IncomeDictionaryEntryDto'];
export type IncomeNote = Schemas['IncomeNoteDto'];
export type IncomeCheckResult = Schemas['IncomeCheckResultDto'];

const incomeApiEndpoints = incomeApi.injectEndpoints({
  endpoints: (builder) => ({
    getIncomeOverview: builder.query<IncomeOverview, void>({
      query: () => 'income/overview',
      providesTags: ['IncomeOverview'],
    }),
    updateIncomeSettings: builder.mutation<IncomeSettings, IncomeSettingsPatch>({
      query: (body) => ({ url: 'income/settings', method: 'PATCH', body }),
      invalidatesTags: ['IncomeOverview'],
    }),
    addIncomeTerm: builder.mutation<IncomeTerm, { term: string; placeholder?: string }>({
      query: (body) => ({ url: 'income/dictionary', method: 'POST', body }),
      invalidatesTags: ['IncomeOverview'],
    }),
    updateIncomeTerm: builder.mutation<IncomeTerm, { id: number; term?: string; placeholder?: string; enabled?: boolean }>({
      query: ({ id, ...body }) => ({
        url: `income/dictionary/${id}`,
        method: 'PATCH',
        body,
      }),
      invalidatesTags: ['IncomeOverview'],
    }),
    removeIncomeTerm: builder.mutation<void, number>({
      query: (id) => ({ url: `income/dictionary/${id}`, method: 'DELETE' }),
      invalidatesTags: ['IncomeOverview'],
    }),
    addIncomeNote: builder.mutation<IncomeNote, string>({
      query: (text) => ({
        url: 'income/notes',
        method: 'POST',
        body: { text },
      }),
      invalidatesTags: ['IncomeOverview'],
    }),
    removeIncomeNote: builder.mutation<void, number>({
      query: (id) => ({ url: `income/notes/${id}`, method: 'DELETE' }),
      invalidatesTags: ['IncomeOverview'],
    }),
    // What a model would see of a text — nothing is sent anywhere.
    checkIncomeText: builder.mutation<IncomeCheckResult, string>({
      query: (text) => ({
        url: 'income/check',
        method: 'POST',
        body: { text },
      }),
    }),
  }),
});

export const {
  useGetIncomeOverviewQuery,
  useUpdateIncomeSettingsMutation,
  useAddIncomeTermMutation,
  useUpdateIncomeTermMutation,
  useRemoveIncomeTermMutation,
  useAddIncomeNoteMutation,
  useRemoveIncomeNoteMutation,
  useCheckIncomeTextMutation,
} = incomeApiEndpoints;
