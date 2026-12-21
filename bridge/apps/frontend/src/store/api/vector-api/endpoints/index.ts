import type { components } from '@pipe/protocol/bridge-api-types';
import vectorApi from '..';

type Schemas = components['schemas'];

export type VectorOverview = Schemas['VectorOverviewDto'];
export type VectorDimension = Schemas['DimensionViewDto'];
export type VectorSkillView = Schemas['SkillViewDto'];
export type VectorSource = Schemas['SourceViewDto'];
export type VectorForecastLine = Schemas['ForecastLineDto'];
export type VectorSprintItem = Schemas['SprintItemViewDto'];
export type VectorEvidence = Schemas['EvidenceViewDto'];
export type VectorUploadResult = Schemas['UploadResultDto'];
export type VectorBacktest = Schemas['BacktestReportDto'];
export type VectorHorizonCheck = Schemas['HorizonCheckDto'];
export type VectorForgetResult = Schemas['ForgetResultDto'];
export type VectorSettingsPatch = Schemas['UpdateVectorSettingsDto'];

export type VectorUploadKind = 'cv' | 'linkedin';

// A multipart upload: the shape the backend's FileInterceptor reads.
function uploadBody(file: File): FormData {
  const form = new FormData();

  form.append('file', file);

  return form;
}

const vectorApiEndpoints = vectorApi.injectEndpoints({
  endpoints: (builder) => ({
    getVectorOverview: builder.query<VectorOverview, void>({
      query: () => 'vector/overview',
      providesTags: ['VectorOverview'],
    }),
    // The facts behind one skill: fetched when the owner opens it, never with the overview.
    getVectorEvidence: builder.query<VectorEvidence[], string>({
      query: (skillId) => `vector/skills/${encodeURIComponent(skillId)}/evidence`,
      providesTags: ['VectorEvidence'],
    }),
    getVectorBacktest: builder.query<VectorBacktest, void>({
      query: () => 'vector/backtest',
      providesTags: ['VectorBacktest'],
    }),
    uploadVectorFile: builder.mutation<VectorUploadResult, File>({
      query: (file) => ({ url: 'vector/uploads', method: 'POST', body: uploadBody(file) }),
      // The server rebuilds the profile in the background, so the overview is refetched now and again shortly (see the page).
      invalidatesTags: ['VectorOverview', 'VectorEvidence'],
    }),
    // Needs the second factor: the shared base query asks for the code and repeats the request.
    deleteVectorUpload: builder.mutation<void, VectorUploadKind>({
      query: (kind) => ({ url: `vector/uploads/${kind}`, method: 'DELETE' }),
      invalidatesTags: ['VectorOverview', 'VectorEvidence'],
    }),
    // The owner's own level of a skill: it outranks the counters and the model until it is given back.
    setVectorSkillLevel: builder.mutation<void, { skillId: string; level: number; note?: string }>({
      query: ({ skillId, ...body }) => ({ url: `vector/skills/${encodeURIComponent(skillId)}/level`, method: 'PUT', body }),
      invalidatesTags: ['VectorOverview'],
    }),
    clearVectorSkillLevel: builder.mutation<void, string>({
      query: (skillId) => ({ url: `vector/skills/${encodeURIComponent(skillId)}/level`, method: 'DELETE' }),
      invalidatesTags: ['VectorOverview'],
    }),
    updateVectorSettings: builder.mutation<void, VectorSettingsPatch>({
      query: (body) => ({ url: 'vector/settings', method: 'PATCH', body }),
      invalidatesTags: ['VectorOverview'],
    }),
    // Lazy only (useLazy…): never fired by loading the page, every click fetches afresh and nothing is kept.
    exportVector: builder.query<string, void>({
      query: () => ({ url: 'vector/export', responseHandler: 'text' }),
      keepUnusedDataFor: 0,
    }),
    forgetVector: builder.mutation<VectorForgetResult, { disable: boolean }>({
      query: ({ disable }) => ({ url: 'vector/forget', method: 'POST', body: { confirm: 'forget', disable } }),
      invalidatesTags: ['VectorOverview', 'VectorEvidence', 'VectorBacktest'],
    }),
  }),
});

export const {
  useGetVectorOverviewQuery,
  useGetVectorEvidenceQuery,
  useGetVectorBacktestQuery,
  useUploadVectorFileMutation,
  useDeleteVectorUploadMutation,
  useSetVectorSkillLevelMutation,
  useClearVectorSkillLevelMutation,
  useUpdateVectorSettingsMutation,
  useLazyExportVectorQuery,
  useForgetVectorMutation,
} = vectorApiEndpoints;
export { vectorApiEndpoints };
