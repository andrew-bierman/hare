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

/** The part of a query that its load error needs. */
export type FailedQuery = { error: unknown; isFetching: boolean; refetch: () => unknown }

export function LoadError({ title, query }: { title: string; query: FailedQuery }) {
	const { error, isFetching, refetch } = query
	return (
		<Empty role="alert">
			<EmptyHeader>
				<EmptyTitle>{title}</EmptyTitle>
				<EmptyDescription>
					{error instanceof Error ? error.message : 'Something went wrong.'}
				</EmptyDescription>
			</EmptyHeader>
			<EmptyContent>
				<Button
					type="button"
					variant="outline"
					disabled={isFetching}
					onClick={() => void refetch()}
				>
					{isFetching && <Spinner />}
					Try again
				</Button>
			</EmptyContent>
		</Empty>
	)
}
