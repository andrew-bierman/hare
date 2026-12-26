// What a page shows when its data could not be loaded.
import { Button } from '@/components/ui/button'
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from '@/components/ui/empty'
import { Spinner } from '@/components/ui/spinner'

export function LoadError({
	title,
	query,
}: {
	title: string
	query: { error: unknown; isFetching: boolean; refetch: () => unknown }
}) {
	const { error, isFetching, refetch } = query
	return (
		<Empty>
			<EmptyHeader>
				<EmptyTitle>{title}</EmptyTitle>
				<EmptyDescription>
					{error instanceof Error ? error.message : 'Something went wrong.'}
				</EmptyDescription>
			</EmptyHeader>
			<EmptyContent>
				<Button variant="outline" disabled={isFetching} onClick={() => void refetch()}>
					{isFetching && <Spinner />}
					Try again
				</Button>
			</EmptyContent>
		</Empty>
	)
}
