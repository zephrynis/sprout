import { createFileRoute } from '@tanstack/react-router'
import { DocPage } from '@/components/docs/doc-page'
import { docQuery } from '@/lib/api/queries'

export const Route = createFileRoute('/_app/docs/$docId')({
  // Its text, also while a link to it is only hovered.
  loader: ({ context, params }) => void context.queryClient.prefetchQuery(docQuery(params.docId)),
  component: Page,
})

function Page() {
  return <DocPage docId={Route.useParams().docId} />
}
