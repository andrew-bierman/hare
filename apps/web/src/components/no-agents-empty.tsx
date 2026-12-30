import { NewAgentDialog } from '@/components/new-agent-dialog'
import { AgentPersona } from '@/components/persona/agent-persona'
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from '@/components/ui/empty'

export function NoAgentsEmpty({ orgId, canCreate }: { orgId: string; canCreate: boolean }) {
	return (
		<Empty className="border border-dashed">
			<EmptyHeader>
				<EmptyMedia>
					<AgentPersona
						look={{ shape: 'ghost', color: 'indigo', temperament: 'cheerful' }}
						className="size-28"
					/>
				</EmptyMedia>
				<EmptyTitle>No agents yet</EmptyTitle>
				<EmptyDescription>
					{canCreate
						? 'Make your first one, give it a name, and start talking.'
						: 'An owner or admin of this organization can create one.'}
				</EmptyDescription>
			</EmptyHeader>
			{canCreate ? (
				<EmptyContent>
					<NewAgentDialog orgId={orgId} />
				</EmptyContent>
			) : null}
		</Empty>
	)
}
