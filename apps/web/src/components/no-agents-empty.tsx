import { BotIcon } from 'lucide-react'
import { NewAgentDialog } from '@/components/new-agent-dialog'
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
				<EmptyMedia variant="icon">
					<BotIcon />
				</EmptyMedia>
				<EmptyTitle>No agents yet</EmptyTitle>
				<EmptyDescription>
					{canCreate
						? 'Create an agent from a template to start chatting.'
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
