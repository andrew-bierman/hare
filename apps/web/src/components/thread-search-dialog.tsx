import { lazy, Suspense, useState } from 'react'

export const loadThreadSearchModal = () => import('./thread-search-modal')

const LazyThreadSearchModal = lazy(loadThreadSearchModal)

export interface ThreadSearchDialogProps {
	agentName: string
	disabled?: boolean
	open: boolean
	onOpenChange: (open: boolean) => void
}

export function ThreadSearchDialog(props: ThreadSearchDialogProps) {
	const [hasOpened, setHasOpened] = useState(props.open)
	if (props.open && !hasOpened) {
		setHasOpened(true)
	}
	if (!props.open && !hasOpened) return null
	return (
		<Suspense fallback={null}>
			<LazyThreadSearchModal {...props} />
		</Suspense>
	)
}
