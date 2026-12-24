// Compact side-by-side Configure pane for the agent chat page: template setup checklist, the core
// settings fields (reusing AgentSettingsForm), and a link to "All settings".
import type { AgentDefinition } from '@hare/definition'
import type { SetupStep } from '@hare/templates'
import { useQuery } from '@tanstack/react-query'
import { Link, useRouteContext } from '@tanstack/react-router'
import {
	CheckCircle2Icon,
	ChevronDownIcon,
	CircleIcon,
	SettingsIcon,
	TriangleAlertIcon,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { AgentSettingsForm } from '@/components/agent-settings'
import { Alert, AlertDescription } from '@/components/ui/alert'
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
	onSetupComplete,
}: {
	agentId: string
	userId: string
	showSetup?: boolean
	onSetupComplete?: () => void
}) {
	const { session } = useRouteContext({ from: '/_app' })
	const orgId = session.session.activeOrganizationId ?? ''
	const { data, isPending, isError, error } = useQuery(agentSettingsQuery(orgId, agentId))
	return (
		<div className="flex h-full min-h-0 flex-col">
			<div className="flex shrink-0 items-center justify-between gap-2 border-b px-4 py-2">
				<span className="font-medium text-sm">Configure</span>
				<Button variant="outline" size="sm" asChild>
					<Link to="/settings/$agentId" params={{ agentId }}>
						<SettingsIcon />
						All settings
					</Link>
				</Button>
			</div>
			<ScrollArea className="min-h-0 flex-1">
				<div className="flex flex-col gap-4 p-4 pb-0">
					{isPending ? (
						<div className="flex flex-col gap-3">
							<Skeleton className="h-20 w-full" />
							<Skeleton className="h-64 w-full" />
						</div>
					) : isError ? (
						<Alert variant="destructive">
							<TriangleAlertIcon />
							<AlertDescription>
								Could not load settings: {error instanceof Error ? error.message : String(error)}
							</AlertDescription>
						</Alert>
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
							<AgentSettingsForm
								key={data.agent.versionNumber}
								settings={data}
								userId={userId}
								mode="compact"
							/>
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
	const [open, setOpen] = useState(!summary.allDone)
	const handledInitial = useRef(false)
	const prevAllDone = useRef(summary.allDone)
	const onCompleteRef = useRef(onComplete)
	onCompleteRef.current = onComplete

	useEffect(() => {
		if (!handledInitial.current) {
			handledInitial.current = true
			if (summary.allDone && focusOnInitialComplete) {
				setOpen(false)
				onCompleteRef.current?.()
			}
			prevAllDone.current = summary.allDone
			return
		}
		if (!prevAllDone.current && summary.allDone) {
			setOpen(false)
			onCompleteRef.current?.()
		}
		prevAllDone.current = summary.allDone
	}, [summary.allDone, focusOnInitialComplete])

	return (
		<Card size="sm">
			<Collapsible open={open} onOpenChange={setOpen}>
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
