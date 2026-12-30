// Compact side-by-side Configure pane for the agent chat page: template setup checklist, the core
// settings fields (reusing AgentSettingsForm), and a link to "All settings".
import type { AgentDefinition } from '@hare/definition'
import type { SetupStep } from '@hare/templates'
import { useQuery } from '@tanstack/react-query'
import { Link, useRouteContext } from '@tanstack/react-router'
import { CheckCircle2Icon, ChevronDownIcon, CircleIcon, SettingsIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { AgentSettingsForm } from '@/components/agent-settings'
import { LoadError } from '@/components/load-error'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
	Item,
	ItemContent,
	ItemDescription,
	ItemGroup,
	ItemMedia,
	ItemTitle,
} from '@/components/ui/item'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { agentSettingsQuery } from '@/lib/agent-settings'
import { setupStepSummary } from '@/lib/setup-steps'

export function AgentConfigurePane({
	agentId,
	userId,
	showSetup,
	showHeader,
	onSetupComplete,
}: {
	agentId: string
	userId: string
	showSetup?: boolean
	/** For the pane beside the chat; the inspector sheet has its own title and link. */
	showHeader?: boolean
	onSetupComplete?: () => void
}) {
	const { session } = useRouteContext({ from: '/_app' })
	const orgId = session.session.activeOrganizationId ?? ''
	const settings = useQuery(agentSettingsQuery(orgId, agentId))
	const { data, isPending, isError } = settings
	return (
		<div className="flex h-full min-h-0 flex-col">
			{showHeader && (
				<div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2">
					<span className="font-medium text-sm">Configure</span>
					<Button variant="outline" size="sm" asChild>
						<Link to="/settings/$agentId" params={{ agentId }}>
							<SettingsIcon />
							All settings
						</Link>
					</Button>
				</div>
			)}
			<ScrollArea className="min-h-0 flex-1">
				<div className="flex flex-col gap-4 p-4 pb-0">
					{isPending ? (
						<div className="flex flex-col gap-3">
							<Skeleton className="h-20 w-full" />
							<Skeleton className="h-64 w-full" />
						</div>
					) : isError ? (
						<LoadError title="Could not load settings" query={settings} />
					) : (
						<>
							{data.setup.length > 0 && (
								<SetupChecklist
									steps={data.setup}
									definition={data.definition}
									focusOnInitialComplete={Boolean(showSetup)}
									onComplete={onSetupComplete}
								/>
							)}
							<AgentSettingsForm key={agentId} settings={data} userId={userId} mode="compact" />
						</>
					)}
				</div>
			</ScrollArea>
		</div>
	)
}

function SetupChecklist({
	steps,
	definition,
	focusOnInitialComplete,
	onComplete,
}: {
	steps: readonly SetupStep[]
	definition: AgentDefinition
	focusOnInitialComplete: boolean
	onComplete?: () => void
}) {
	const summary = setupStepSummary(steps, definition)
	const [openOverride, setOpenOverride] = useState<{ forAllDone: boolean; open: boolean } | null>(
		null,
	)
	const open = openOverride?.forAllDone === summary.allDone ? openOverride.open : !summary.allDone
	const handledInitial = useRef(false)
	const prevAllDone = useRef(summary.allDone)
	const onCompleteRef = useRef(onComplete)

	useEffect(() => {
		onCompleteRef.current = onComplete
	}, [onComplete])

	useEffect(() => {
		if (!handledInitial.current) {
			handledInitial.current = true
			if (summary.allDone && focusOnInitialComplete) {
				onCompleteRef.current?.()
			}
			prevAllDone.current = summary.allDone
			return
		}
		if (!prevAllDone.current && summary.allDone) {
			onCompleteRef.current?.()
		}
		prevAllDone.current = summary.allDone
	}, [summary.allDone, focusOnInitialComplete])

	return (
		<Card size="sm">
			<Collapsible
				open={open}
				onOpenChange={(next) => setOpenOverride({ forAllDone: summary.allDone, open: next })}
			>
				<CardHeader>
					<CollapsibleTrigger asChild>
						<button
							type="button"
							className="flex w-full items-center justify-between gap-2 text-left"
						>
							<div className="flex items-center gap-2">
								<CardTitle>Setup</CardTitle>
								<Badge variant={summary.allDone ? 'secondary' : 'outline'}>
									{summary.doneCount}/{summary.total}
								</Badge>
							</div>
							<ChevronDownIcon
								className={`size-4 text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`}
							/>
						</button>
					</CollapsibleTrigger>
				</CardHeader>
				<CollapsibleContent>
					<CardContent className="pt-3">
						<ItemGroup className="gap-2">
							{summary.items.map((item) => (
								<Item key={item.step} variant="muted" size="sm">
									<ItemMedia variant="icon">
										{item.done ? (
											<CheckCircle2Icon className="text-foreground" />
										) : (
											<CircleIcon className="text-muted-foreground" />
										)}
									</ItemMedia>
									<ItemContent>
										<ItemTitle>{item.title}</ItemTitle>
										<ItemDescription>{item.description}</ItemDescription>
									</ItemContent>
								</Item>
							))}
						</ItemGroup>
					</CardContent>
				</CollapsibleContent>
			</Collapsible>
		</Card>
	)
}
