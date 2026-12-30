/** The model a workspace has connected, which writes the guides to its pull requests. */
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import { useViewer } from '@/lib/session'
import { request } from './client'

export type AiProvider = 'anthropic' | 'openai'

export interface AiSettings {
  workspaceId: string
  /** False until the installation has an encryption key. */
  canConnect: boolean
  mayAllowPrivateNetwork: boolean
  /** Guides asked for in the last 24 hours. */
  usedToday: number
  connection: {
    provider: AiProvider
    /** Null for Anthropic. */
    baseUrl: string | null
    model: string
    hasKey: boolean
    allowPrivateNetwork: boolean
    allowPrivateCode: boolean
    dailyLimit: number
  } | null
}

export interface AiConnectionInput {
  provider: AiProvider
  baseUrl?: string
  model: string
  /** Left out, the one that is stored stays. Null: none, for an endpoint that needs none. */
  apiKey?: string | null
  allowPrivateNetwork: boolean
}

/** Every request names whom the page shows, and is refused if someone else is signed in by now. */
const as = (viewer: string) => ({ 'X-Sprout-Viewer': viewer })

const aiApi = {
  settings: (viewer: string) => request<AiSettings>('GET', '/ai/settings', undefined, as(viewer)),
  connect: (input: AiConnectionInput, viewer: string) => request<AiSettings>('PUT', '/ai/connection', input, as(viewer)),
  update: (changes: { allowPrivateCode?: boolean; dailyLimit?: number }, viewer: string) => request<AiSettings>('PATCH', '/ai/settings', changes, as(viewer)),
  remove: (_input: void, viewer: string) => request<void>('DELETE', '/ai/connection', undefined, as(viewer)),
}

export const aiSettingsQuery = (viewer: string) =>
  queryOptions({ queryKey: ['ai', viewer], queryFn: () => aiApi.settings(viewer), enabled: viewer !== '' })

function useAiMutation<TInput, TResult extends AiSettings | void>(change: (input: TInput, viewer: string) => Promise<TResult>) {
  const queryClient = useQueryClient()
  const viewer = useViewer()
  return useMutation({
    mutationFn: (input: TInput) => change(input, viewer),
    onSuccess: async (settings) => {
      const { queryKey } = aiSettingsQuery(viewer)
      if (settings) queryClient.setQueryData(queryKey, settings)
      else await queryClient.invalidateQueries({ queryKey })
      // Whether there can be guides follows from it.
      queryClient.removeQueries({ queryKey: ['pull-requests', 'guide'] })
    },
  })
}

export const useConnectAi = () => useAiMutation(aiApi.connect)
export const useUpdateAi = () => useAiMutation(aiApi.update)
export const useRemoveAi = () => useAiMutation(aiApi.remove)
