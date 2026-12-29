import { AiMagicIcon } from '@hugeicons/core-free-icons'
import { useQuery } from '@tanstack/react-query'
import { type FormEvent, useState } from 'react'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { ErrorState } from '@/components/ui/error-state'
import { Field } from '@/components/ui/field'
import { Select } from '@/components/ui/select/select'
import { SkeletonBlock } from '@/components/ui/skeleton-block'
import { type AiProvider, type AiSettings, aiSettingsQuery, useConnectAi, useRemoveAi, useUpdateAi } from '@/lib/api/ai'
import { messageOf } from '@/lib/api/client'
import { useSession, useViewer } from '@/lib/session'
import { FormFooter } from './form-footer'
import { SettingsButton } from './settings-button'
import { Section, SettingsPlaceholder } from './settings-layout'
import { carriesOver, keyToSend } from './stored-key'
import { Toggle } from './toggle'

const DEFAULT_MODEL = 'claude-opus-5-6'

/** Which model writes the guides to pull requests, and what may be sent to it. For owners. */
export function AiPage() {
  const isOwner = useSession()?.role === 'owner'
  const settings = useQuery({ ...aiSettingsQuery(useViewer()), enabled: isOwner })
  const about = { title: 'AI', description: 'The model that writes guides to pull requests.', icon: AiMagicIcon }
  if (!isOwner) {
    return <SettingsPlaceholder {...about} state="Only owners can change this" detail="Ask an owner of this workspace." link={{ to: '/pull-requests', label: 'Pull requests' }} />
  }
  if (settings.isPending) return <SkeletonBlock label="Loading AI settings" className="h-60" />
  if (!settings.data) return <ErrorState title="The AI settings could not be loaded" onRetry={() => void settings.refetch()} />
  if (!settings.data.canConnect) {
    return (
      <SettingsPlaceholder
        {...about}
        state="An encryption key is needed first"
        detail="Whoever runs this installation has to set SPROUT_SECRET_KEY, so that your API key is never stored as it is."
        link={{ to: '/settings/integrations', label: 'Integrations' }}
      />
    )
  }
  const { connection } = settings.data
  return (
    <>
      <Connection settings={settings.data} />
      {connection && <Limits key={connection.dailyLimit} connection={connection} usedToday={settings.data.usedToday} />}
      {connection && <Remove />}
    </>
  )
}

function Connection({ settings }: { settings: AiSettings }) {
  const { connection } = settings
  const connect = useConnectAi()
  const [provider, setProvider] = useState<AiProvider>(connection?.provider ?? 'anthropic')
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? '')
  const [model, setModel] = useState(connection?.model ?? DEFAULT_MODEL)
  const [apiKey, setApiKey] = useState('')
  const [dropKey, setDropKey] = useState(false)
  const [allowPrivateNetwork, setAllowPrivateNetwork] = useState(connection?.allowPrivateNetwork ?? false)
  const [submitted, setSubmitted] = useState(false)
  const isOwn = provider === 'openai'
  const server = { provider, baseUrl: isOwn ? baseUrl : null }
  const keepsKey = carriesOver(connection, server)
  const isDropping = isOwn && dropKey && !apiKey.trim()
  const errors = {
    baseUrl: isOwn && !/^https?:\/\/\S+$/.test(baseUrl.trim()) ? 'Enter a full address, such as https://api.openai.com/v1.' : undefined,
    model: model.trim() ? undefined : 'Enter the name of a model.',
    apiKey: !isOwn && !keepsKey && !apiKey.trim() ? 'Enter an API key.' : undefined,
  }
  const edit = (set: (value: string) => void) => (event: { target: { value: string } }) => {
    set(event.target.value)
    connect.reset()
  }

  function changeProvider(next: string) {
    connect.reset()
    setProvider(next as AiProvider)
    setModel(next === connection?.provider ? connection.model : next === 'anthropic' ? DEFAULT_MODEL : '')
    setApiKey('')
    setDropKey(false)
    setSubmitted(false)
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    setSubmitted(true)
    if (Object.values(errors).some(Boolean)) return
    connect.mutate(
      { provider, model: model.trim(), allowPrivateNetwork: isOwn && allowPrivateNetwork, ...(isOwn ? { baseUrl: baseUrl.trim() } : {}), apiKey: keyToSend(connection, server, apiKey, dropKey) },
      {
        onSuccess: (saved) => {
          setBaseUrl(saved.connection?.baseUrl ?? '')
          setApiKey('')
          setDropKey(false)
          setSubmitted(false)
        },
      },
    )
  }

  return (
    <Section
      title="Model for guides"
      description="When someone opens the Guide page of a pull request, this model writes a walk through the changes. The title, description and changes are sent to it, and the workspace pays for it. Everyone who can read the pull request can read the guide."
    >
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        <Select
          label="Provider"
          value={provider}
          onValueChange={changeProvider}
          options={[
            { value: 'anthropic', label: 'Anthropic' },
            { value: 'openai', label: 'OpenAI, or an endpoint that works like it' },
          ]}
        />
        {isOwn && (
          <Field
            label="Address"
            type="url"
            value={baseUrl}
            onChange={edit(setBaseUrl)}
            maxLength={500}
            autoComplete="off"
            spellCheck={false}
            placeholder="https://api.openai.com/v1"
            hint="Everything before /chat/completions."
            error={submitted ? errors.baseUrl : undefined}
          />
        )}
        <Field
          label="Model"
          value={model}
          onChange={edit(setModel)}
          maxLength={200}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          hint="As the provider calls it. It has to take long texts: up to about 50,000 tokens for one guide."
          error={submitted ? errors.model : undefined}
        />
        <Field
          label="API key"
          type="password"
          value={apiKey}
          onChange={edit(setApiKey)}
          maxLength={1000}
          autoComplete="off"
          placeholder={keepsKey && !isDropping ? 'Stored. Leave empty to keep it' : undefined}
          hint={isOwn ? 'Stored encrypted and never shown again. Leave it out if the endpoint needs none.' : 'Stored encrypted and never shown again. A Claude subscription cannot be used, because guides are shared.'}
          error={submitted ? errors.apiKey : undefined}
        />
        {isOwn && keepsKey && (
          <Toggle
            label="Remove the stored key"
            description="For an endpoint that needs none. The guides stay."
            checked={isDropping}
            disabled={apiKey.trim() !== ''}
            onChange={(drop) => {
              setDropKey(drop)
              connect.reset()
            }}
          />
        )}
        {isOwn && (settings.mayAllowPrivateNetwork || allowPrivateNetwork) && (
          <Toggle
            label="Allow a private network address"
            description="For a model on your own network. Also allows plain http. Only administrators of this installation can turn it on."
            checked={allowPrivateNetwork}
            onChange={setAllowPrivateNetwork}
          />
        )}
        <FormFooter
          label={connection ? 'Save changes' : 'Connect'}
          pendingLabel="Trying it out…"
          pending={connect.isPending}
          error={connect.isError ? messageOf(connect.error, 'That could not be saved. Try again.') : undefined}
          success={connect.isSuccess ? 'It answered, and is saved.' : undefined}
        />
      </form>
    </Section>
  )
}

function Limits({ connection, usedToday }: { connection: NonNullable<AiSettings['connection']>; usedToday: number }) {
  const allow = useUpdateAi()
  const update = useUpdateAi()
  const [limit, setLimit] = useState(String(connection.dailyLimit))
  const isValid = /^\d{1,5}$/.test(limit.trim()) && Number(limit) <= 10_000
  return (
    <>
      <Section title="Private code">
        <Toggle
          label="Write guides for private repositories"
          description="Sends their changes to the provider above. Off until you allow it, and off again if you change the provider or the address. Repositories that agents are kept out of never get guides."
          checked={allow.isPending ? (allow.variables.allowPrivateCode ?? connection.allowPrivateCode) : connection.allowPrivateCode}
          disabled={allow.isPending}
          onChange={(allowPrivateCode) => allow.mutate({ allowPrivateCode })}
        />
        {allow.isError && (
          <p role="alert" className="text-sm text-destructive">
            {messageOf(allow.error, 'That could not be saved. Try again.')}
          </p>
        )}
      </Section>
      <Section title="Limit" description={`${usedToday} of ${connection.dailyLimit} guides were asked for in the last 24 hours. Attempts that failed count too.`}>
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            if (isValid) update.mutate({ dailyLimit: Number(limit) })
          }}
        >
          <Field
            label="Guides in 24 hours"
            inputMode="numeric"
            value={limit}
            onChange={(event) => setLimit(event.target.value)}
            maxLength={5}
            hint="For the whole workspace. With 0, none are written."
            error={isValid ? undefined : 'Enter a number up to 10,000.'}
          />
          <FormFooter
            label="Save limit"
            pendingLabel="Saving…"
            pending={update.isPending}
            disabled={!isValid || Number(limit) === connection.dailyLimit}
            error={update.isError ? messageOf(update.error, 'The limit could not be saved. Try again.') : undefined}
          />
        </form>
      </Section>
    </>
  )
}

function Remove() {
  const remove = useRemoveAi()
  const [isAsking, setIsAsking] = useState(false)
  return (
    <Section
      title="Remove the connection"
      description="Deletes the key and every guide in this workspace."
      action={<SettingsButton onClick={() => setIsAsking(true)}>Remove</SettingsButton>}
    >
      {isAsking && (
        <ConfirmDialog
          title="Remove the model?"
          description="Its key and all guides of this workspace are deleted, and nothing more is sent to it. What was sent before stays with the provider."
          confirmLabel="Remove"
          isPending={remove.isPending}
          error={remove.isError && messageOf(remove.error, 'It could not be removed. Try again.')}
          onConfirm={() => remove.mutate(undefined, { onSuccess: () => setIsAsking(false) })}
          onClose={() => {
            setIsAsking(false)
            remove.reset()
          }}
        />
      )}
    </Section>
  )
}
