import chatApi from '..';
import { deltaSince } from '../../incrementalSince';

export type ChatModelId = 'sonnet' | 'opus' | 'haiku' | 'gpt' | 'deepseek' | 'qwen' | 'custom' | 'codex';

export interface ChatMeta {
  id: number;
  model: ChatModelId;
  /** The stored key a 'custom' chat runs on; null for every other model. */
  providerCredentialId?: number | null;
  /** Spare models tried in order when the model's provider refuses or runs out; null = none. */
  fallbackModels?: ChatModelId[] | null;
  title: string | null;
  // Name of the saved Context attached at creation; the text itself never reaches the browser.
  contextName?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ChatMessageRole = 'user' | 'assistant';
export type ChatMessageStatus = 'pending' | 'running' | 'complete' | 'failed';

/** A file or image attached to a message (Claude chats only). */
export interface ChatAttachmentMeta {
  id: number;
  name: string;
  size: number;
  isImage: boolean;
  /** Null while uploaded but not yet sent. */
  messageId: number | null;
}

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_MESSAGE = 5;

export interface ChatMessageMeta {
  id: number;
  chatId: number;
  role: ChatMessageRole;
  content: string;
  status: ChatMessageStatus;
  errorMessage: string | null;
  /** The partial reply of a running turn (what the model has written so far), or null. */
  progress?: string | null;
  /** The model's reasoning behind this reply (Claude only), or null. */
  reasoning?: string | null;
  /** The spare model that answered this reply because the chat's own model's provider failed, or null. */
  modelOverride?: string | null;
  attachments: ChatAttachmentMeta[];
  createdAt: string;
  updatedAt: string;
}

const chatApiEndpoints = chatApi.injectEndpoints({
  endpoints: (builder) => ({
    // `q` (2+ chars) narrows the list to chats whose title or messages contain it; without it the key stays `undefined`.
    listChats: builder.query<ChatMeta[], { q?: string } | void>({
      query: (args) => (args && args.q ? { url: 'chat/chats', params: { q: args.q } } : 'chat/chats'),
      providesTags: ['Chat'],
    }),
    createChat: builder.mutation<ChatMeta, { model: ChatModelId; contextId?: number; providerCredentialId?: number; requiredCapability?: string; fallbackModels?: ChatModelId[] }>({
      query: (body) => ({ url: 'chat/chats', method: 'POST', body }),
      invalidatesTags: ['Chat'],
    }),
    // Adds a finished Worker job's outcome to the chat's context (409 if unfinished or already attached).
    attachRunResult: builder.mutation<ChatMeta, { chatId: number; jobId: number }>({
      query: ({ chatId, jobId }) => ({ url: `chat/chats/${chatId}/run-results`, method: 'POST', body: { jobId } }),
      invalidatesTags: ['Chat'],
    }),
    deleteChat: builder.mutation<void, number>({
      query: (id) => ({ url: `chat/chats/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Chat'],
    }),
    renameChat: builder.mutation<ChatMeta, { id: number; title: string }>({
      query: ({ id, title }) => ({ url: `chat/chats/${id}`, method: 'PATCH', body: { title } }),
      invalidatesTags: ['Chat'],
    }),
    // `model` and/or `providerCredentialId`: a key alone moves a custom chat to another server.
    updateChatModel: builder.mutation<ChatMeta, { id: number; model?: ChatModelId; providerCredentialId?: number; fallbackModels?: ChatModelId[] }>({
      query: ({ id, ...body }) => ({ url: `chat/chats/${id}`, method: 'PATCH', body }),
      invalidatesTags: ['Chat'],
    }),
    // Polled every second while a reply is pending (ChatPage), so the whole thread would be
    // re-fetched on every tick unless this stays incremental. Once a chat's messages are cached,
    // only what's changed since the newest `updatedAt` already held is fetched and merged in —
    // a reply's `progress` ticking up, a status flip, or a brand-new message all bump it, so
    // nothing is missed. Messages are never individually deleted (only a whole chat, which drops
    // its own cache entry with it), so there's no removal case to handle on top of this.
    listMessages: builder.query<ChatMessageMeta[], number>({
      async queryFn(chatId, api, _extraOptions, baseQuery) {
        const cached = cachedMessages(api.getState, chatId);
        const since = cached?.length ? newestUpdatedAt(cached) : undefined;

        if (cached && since !== undefined) {
          const delta = await baseQuery(
            `chat/chats/${chatId}/messages?updatedAfter=${encodeURIComponent(deltaSince(since))}`,
          );
          if (delta.error) return { error: delta.error };

          return { data: mergeMessages(cached, delta.data as ChatMessageMeta[]) };
        }

        const whole = await baseQuery(`chat/chats/${chatId}/messages`);
        if (whole.error) return { error: whole.error };

        return { data: whole.data as ChatMessageMeta[] };
      },
      providesTags: (_result, _error, chatId) => [{ type: 'ChatMessages', id: chatId }],
    }),
    sendMessage: builder.mutation<
      { userMessage: ChatMessageMeta; assistantMessage: ChatMessageMeta },
      { chatId: number; content: string; attachmentIds?: number[] }
    >({
      query: ({ chatId, content, attachmentIds }) => ({
        url: `chat/chats/${chatId}/messages`,
        method: 'POST',
        body: attachmentIds && attachmentIds.length > 0 ? { content, attachmentIds } : { content },
      }),
      invalidatesTags: (_result, _error, { chatId }) => [{ type: 'ChatMessages', id: chatId }, 'Chat'],
    }),
    // Re-runs the newest failed reply: the same message goes back to pending.
    retryChatTurn: builder.mutation<ChatMessageMeta, { chatId: number; messageId: number }>({
      query: ({ messageId }) => ({ url: `chat/messages/${messageId}/retry`, method: 'POST' }),
      invalidatesTags: (_result, _error, { chatId }) => [{ type: 'ChatMessages', id: chatId }, 'Chat'],
    }),
  }),
});

function cachedMessages(getState: () => unknown, chatId: number): ChatMessageMeta[] | undefined {
  type State = Parameters<ReturnType<typeof chatApiEndpoints.endpoints.listMessages.select>>[0];

  return chatApiEndpoints.endpoints.listMessages.select(chatId)(getState() as State).data;
}

function newestUpdatedAt(messages: ChatMessageMeta[]): string | undefined {
  return messages.reduce<string | undefined>(
    (latest, message) => (latest === undefined || message.updatedAt > latest ? message.updatedAt : latest),
    undefined,
  );
}

// `createdAt` never changes, so sorting by it keeps the thread in the same order no matter how
// many times an existing message (its `progress`/`status`/`content`) is merged in-place.
function mergeMessages(cached: ChatMessageMeta[], delta: ChatMessageMeta[]): ChatMessageMeta[] {
  if (delta.length === 0) return cached;

  const byId = new Map(cached.map((message) => [message.id, message]));
  for (const message of delta) byId.set(message.id, message);

  return Array.from(byId.values()).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}

export const {
  useListChatsQuery,
  useCreateChatMutation,
  useDeleteChatMutation,
  useRenameChatMutation,
  useUpdateChatModelMutation,
  useAttachRunResultMutation,
  useListMessagesQuery,
  useSendMessageMutation,
  useRetryChatTurnMutation,
} = chatApiEndpoints;
export { chatApiEndpoints };
