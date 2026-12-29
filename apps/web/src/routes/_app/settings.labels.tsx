import { createFileRoute } from '@tanstack/react-router'
import { LabelsPage } from '@/components/settings/labels-page'

export const Route = createFileRoute('/_app/settings/labels')({
  component: LabelsPage,
})
