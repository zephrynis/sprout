import { useId, useState } from 'react'
import { Input } from '@/components/ui/input/input'
import { Select } from '@/components/ui/select/select'
import type { RunPreview } from '@/lib/api/agents'
import type { AgentName } from '@/lib/api/client'
import styles from './runs.module.css'
import { modelFor, type TypedModel } from './typed-model'

type Shown = Pick<RunPreview, 'agent' | 'agents' | 'agentKind'> & { model?: string | null }

/** Which program, and which model of it, someone picked in a dialog. Until they do, it is what the API suggests. */
export function useAgentChoice() {
  const [agent, setAgent] = useState<AgentName>()
  const [typed, setTyped] = useState<TypedModel | null>(null)
  const shownIn = (preview: Shown) => agent ?? preview.agent
  return {
    agent,
    /** While another program is being read about, `preview` is still that of the one before. */
    shownIn,
    modelFor: (preview: Shown) => modelFor(shownIn(preview), typed, preview),
    choose(next: AgentName) {
      setAgent(next)
      setTyped(null)
    },
    typeModel: (preview: Shown, name: string) => setTyped({ agent: shownIn(preview), name }),
  }
}

export type AgentChoice = ReturnType<typeof useAgentChoice>

/** `onChoose` is told about another program, which changes what is sent and whose account pays. */
export function AgentFields({ preview, choice, onChoose }: { preview: Shown; choice: AgentChoice; onChoose?: () => void }) {
  const listId = useId()
  const name = choice.shownIn(preview)
  const models = preview.agents.find((agent) => agent.name === name)?.models ?? []
  return (
    <div className={styles.agentFields}>
      {preview.agents.length > 1 && (
        <Select
          label="Agent"
          value={name}
          onValueChange={(next) => {
            choice.choose(next as AgentName)
            onChoose?.()
          }}
          options={preview.agents.map(({ name: value, title, isConnected }) => ({
            value,
            label: isConnected ? title : `${title} (connect it first)`,
            disabled: !isConnected,
          }))}
        />
      )}
      <Input
        label="Model (optional)"
        value={choice.modelFor(preview)}
        onChange={(event) => choice.typeModel(preview, event.target.value)}
        list={listId}
        placeholder="The usual one"
        // The same as the API takes.
        pattern="[A-Za-z0-9][A-Za-z0-9._:\-]*"
        title="The name of a model, without spaces"
        maxLength={100}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
      />
      <datalist id={listId}>
        {models.map((model) => (
          <option key={model} value={model} />
        ))}
      </datalist>
    </div>
  )
}

export const titleIn = ({ agent, agents }: Shown) => agents.find(({ name }) => name === agent)?.title ?? 'agent'

/** Whose plan or bill it is. */
export function AgentAccountName({ preview }: { preview: Shown }) {
  return (
    <>
      your {titleIn(preview)} account{preview.agentKind && <> (<strong>{preview.agentKind}</strong>)</>}
    </>
  )
}
