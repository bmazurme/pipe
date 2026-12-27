import type { components } from '@pipe/protocol/bridge-api-types';
import incomeApi from '..';

type Schemas = components['schemas'];

export type IncomeOverview = Schemas['IncomeOverviewDto'];
export type IncomeSettings = Schemas['IncomeSettingsDto'];
export type IncomeSettingsPatch = Schemas['UpdateIncomeSettingsDto'];
export type IncomeTerm = Schemas['IncomeDictionaryEntryDto'];
export type IncomeNote = Schemas['IncomeNoteDto'];
export type IncomeCheckResult = Schemas['IncomeCheckResultDto'];
export type IncomeAsset = Schemas['IncomeAssetDto'];
export type IncomeAssetInput = Schemas['CreateIncomeAssetDto'];
export type IncomeImportResult = Schemas['IncomeImportResultDto'];
export type IncomeProfile = Schemas['IncomeProfileDto'];
export type IncomeIdeas = Schemas['IncomeIdeasDto'];
export type IncomeIdea = Schemas['IncomeIdeaDto'];
export type IncomeGrants = Schemas['IncomeGrantsDto'];
export type IncomeGrant = Schemas['IncomeGrantDto'];
export type IncomeGrantCheck = Schemas['IncomeGrantCheckDto'];
export type IncomeMarket = Schemas['IncomeMarketDto'];
export type IncomeMarketTerm = Schemas['MarketTermDto'];
export type IncomeMarketCheck = Schemas['MarketCheckDto'];

const incomeApiEndpoints = incomeApi.injectEndpoints({
  endpoints: (builder) => ({
    getIncomeOverview: builder.query<IncomeOverview, void>({
      query: () => 'income/overview',
      providesTags: ['IncomeOverview'],
    }),
    updateIncomeSettings: builder.mutation<IncomeSettings, IncomeSettingsPatch>({
      query: (body) => ({ url: 'income/settings', method: 'PATCH', body }),
      invalidatesTags: ['IncomeOverview', 'IncomeProfile'],
    }),
    addIncomeTerm: builder.mutation<IncomeTerm, { term: string; placeholder?: string }>({
      query: (body) => ({ url: 'income/dictionary', method: 'POST', body }),
      invalidatesTags: ['IncomeOverview', 'IncomeProfile'],
    }),
    updateIncomeTerm: builder.mutation<IncomeTerm, { id: number; term?: string; placeholder?: string; enabled?: boolean }>({
      query: ({ id, ...body }) => ({
        url: `income/dictionary/${id}`,
        method: 'PATCH',
        body,
      }),
      invalidatesTags: ['IncomeOverview', 'IncomeProfile'],
    }),
    removeIncomeTerm: builder.mutation<void, number>({
      query: (id) => ({ url: `income/dictionary/${id}`, method: 'DELETE' }),
      invalidatesTags: ['IncomeOverview', 'IncomeProfile'],
    }),
    addIncomeNote: builder.mutation<IncomeNote, string>({
      query: (text) => ({
        url: 'income/notes',
        method: 'POST',
        body: { text },
      }),
      invalidatesTags: ['IncomeOverview', 'IncomeProfile'],
    }),
    removeIncomeNote: builder.mutation<void, number>({
      query: (id) => ({ url: `income/notes/${id}`, method: 'DELETE' }),
      invalidatesTags: ['IncomeOverview', 'IncomeProfile'],
    }),
    // The profile the models will get (asks the sources: Vector first, the owner's own text last) and its anonymised preview.
    getIncomeProfile: builder.query<IncomeProfile, void>({
      query: () => 'income/profile',
      providesTags: ['IncomeProfile'],
    }),
    addIncomeAsset: builder.mutation<IncomeAsset, IncomeAssetInput>({
      query: (body) => ({ url: 'income/assets', method: 'POST', body }),
      invalidatesTags: ['IncomeOverview', 'IncomeProfile'],
    }),
    updateIncomeAsset: builder.mutation<IncomeAsset, Partial<IncomeAssetInput> & { id: number }>({
      query: ({ id, ...body }) => ({ url: `income/assets/${id}`, method: 'PATCH', body }),
      invalidatesTags: ['IncomeOverview', 'IncomeProfile'],
    }),
    removeIncomeAsset: builder.mutation<void, number>({
      query: (id) => ({ url: `income/assets/${id}`, method: 'DELETE' }),
      invalidatesTags: ['IncomeOverview', 'IncomeProfile'],
    }),
    importIncomeAssets: builder.mutation<IncomeImportResult[], void>({
      query: () => ({ url: 'income/assets/import-github', method: 'POST' }),
      invalidatesTags: ['IncomeOverview', 'IncomeProfile'],
    }),
    // The ideas, whether a model works on them now, the last run and the week's budget.
    getIncomeIdeas: builder.query<IncomeIdeas, void>({
      query: () => 'income/ideas',
      providesTags: ['IncomeIdeas'],
    }),
    // Starts in the background; the page polls getIncomeIdeas while `running`.
    generateIncomeIdeas: builder.mutation<void, void>({
      query: () => ({ url: 'income/ideas/generate', method: 'POST' }),
      invalidatesTags: ['IncomeIdeas'],
    }),
    markIncomeIdea: builder.mutation<IncomeIdea, { id: number; status: IncomeIdea['status']; note?: string | null }>({
      query: ({ id, ...body }) => ({ url: `income/ideas/${id}`, method: 'PATCH', body }),
      invalidatesTags: ['IncomeIdeas'],
    }),
    developIncomeIdea: builder.mutation<void, { id: number; note?: string }>({
      query: ({ id, ...body }) => ({ url: `income/ideas/${id}/develop`, method: 'POST', body }),
      invalidatesTags: ['IncomeIdeas'],
    }),
    // Grant calls as the sources show them, and each source's state. Collected only — the owner decides.
    getIncomeGrants: builder.query<IncomeGrants, void>({
      query: () => 'income/grants',
      providesTags: ['IncomeGrants'],
    }),
    checkIncomeGrants: builder.mutation<IncomeGrantCheck[], void>({
      query: () => ({ url: 'income/grants/check', method: 'POST' }),
      invalidatesTags: ['IncomeGrants'],
    }),
    markIncomeGrant: builder.mutation<IncomeGrant, { id: number; mark: IncomeGrant['mark'] }>({
      query: ({ id, ...body }) => ({ url: `income/grants/${id}`, method: 'PATCH', body }),
      invalidatesTags: ['IncomeGrants'],
    }),
    // Where the market goes (job boards as data only) and each board's state.
    getIncomeMarket: builder.query<IncomeMarket, void>({
      query: () => 'income/market',
      providesTags: ['IncomeMarket'],
    }),
    checkIncomeMarket: builder.mutation<IncomeMarketCheck[], void>({
      query: () => ({ url: 'income/market/check', method: 'POST' }),
      invalidatesTags: ['IncomeMarket'],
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
  useGetIncomeProfileQuery,
  useAddIncomeAssetMutation,
  useUpdateIncomeAssetMutation,
  useRemoveIncomeAssetMutation,
  useImportIncomeAssetsMutation,
  useGetIncomeIdeasQuery,
  useGenerateIncomeIdeasMutation,
  useMarkIncomeIdeaMutation,
  useDevelopIncomeIdeaMutation,
  useGetIncomeGrantsQuery,
  useCheckIncomeGrantsMutation,
  useMarkIncomeGrantMutation,
  useGetIncomeMarketQuery,
  useCheckIncomeMarketMutation,
} = incomeApiEndpoints;
