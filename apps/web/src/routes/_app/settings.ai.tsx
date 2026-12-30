import { createFileRoute } from '@tanstack/react-router'
import { AiPage } from '@/components/settings/ai-page'

export const Route = createFileRoute('/_app/settings/ai')({
  component: AiPage,
})
