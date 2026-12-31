import { cn } from 'cn'
import type { ReactNode } from 'react'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useContainerWide } from '@/hooks/use-container-wide'

export const SETUP_SPLIT_MIN_WIDTH = 720

/**
 * Renders the setup configure and chat panes side-by-side when the content area is at least 720px
 * wide, or as tabs when narrower. Keeps a single panel tree mounted so crossing the threshold
 * (e.g. collapsing the sidebar or resizing) never remounts chat or discards unsaved configure edits.
 */
export function AgentSetupLayout({
	tab,
	onTabChange,
	configurePane,
	chatPane,
}: {
	tab: 'chat' | 'configure'
	onTabChange: (tab: 'chat' | 'configure') => void
	configurePane: ReactNode
	chatPane: ReactNode
}) {
	const { ref, isWide } = useContainerWide(SETUP_SPLIT_MIN_WIDTH)

	return (
		<div ref={ref} className="flex min-h-0 flex-1 flex-col">
			<Tabs
				value={tab}
				onValueChange={(value) => onTabChange(value as 'chat' | 'configure')}
				className="flex min-h-0 flex-1 flex-col gap-0"
			>
				{!isWide && (
					<div className="shrink-0 border-b px-4 py-2">
						<TabsList className="w-full">
							<TabsTrigger value="chat">Chat</TabsTrigger>
							<TabsTrigger value="configure">Configure</TabsTrigger>
						</TabsList>
					</div>
				)}
				<ResizablePanelGroup orientation="horizontal" className="min-h-0 flex-1">
					<ResizablePanel
						defaultSize="38%"
						minSize="25%"
						maxSize="60%"
						className={cn(
							'min-h-0',
							!isWide && (tab === 'configure' ? 'flex-1! basis-full!' : 'hidden'),
						)}
					>
						<TabsContent
							value="configure"
							forceMount
							className={cn(
								'h-full min-h-0 overflow-hidden',
								!isWide && tab !== 'configure' && 'hidden',
							)}
						>
							{configurePane}
						</TabsContent>
					</ResizablePanel>
					<ResizableHandle withHandle className={cn(!isWide && 'hidden')} />
					<ResizablePanel
						defaultSize="62%"
						minSize="35%"
						className={cn(
							'min-h-0',
							!isWide && (tab === 'chat' ? 'flex-1! basis-full!' : 'hidden'),
						)}
					>
						<TabsContent
							value="chat"
							forceMount
							className={cn('h-full min-h-0', !isWide && tab !== 'chat' && 'hidden')}
						>
							{chatPane}
						</TabsContent>
					</ResizablePanel>
				</ResizablePanelGroup>
			</Tabs>
		</div>
	)
}
