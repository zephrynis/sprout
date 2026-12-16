import { IconHammer } from '@tabler/icons-react'
import { EmptyState, PageHeader } from '@/components/states'

/** Stand-in for a page that has a place in the navigation but has not been built yet. */
export function ComingSoon({ title }: { title: string }) {
  return (
    <>
      <PageHeader>
        <h1 className="font-medium">{title}</h1>
      </PageHeader>
      <EmptyState
        icon={IconHammer}
        title={`${title} is not built yet`}
        description="This page has a place in the navigation, but nothing to show for now."
      />
    </>
  )
}
