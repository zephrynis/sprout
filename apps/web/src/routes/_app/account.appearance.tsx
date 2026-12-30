import { createFileRoute } from '@tanstack/react-router'
import { AppearancePage } from '@/components/settings/appearance-page'

export const Route = createFileRoute('/_app/account/appearance')({ component: AppearancePage })
