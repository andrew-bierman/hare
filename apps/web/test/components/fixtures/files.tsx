import { AgentFiles } from '@/components/agent-files'
import type { Fixture } from '../fixture'
import { ISO_DATE, LONG_FILENAME, LONG_ID, many } from '../hostile'

const files = many(8, (index) => ({
	id: `file_${index}`,
	filename: `${index}_${LONG_FILENAME}`,
	mediaType: index % 2 ? 'text/plain' : 'application/vnd.ms-excel',
	size: 9_876_543,
	url: `/api/v1/orgs/o/agents/a/files/file_${index}`,
	workspacePath: `/workspace/uploads/${LONG_ID}/${LONG_FILENAME}`,
	createdAt: ISO_DATE,
}))

export const fixtures: Fixture[] = [
	{
		file: 'agent-files.tsx',
		render: () => <AgentFiles orgId="o" agentId="a" />,
		api: [[/^GET .*\/files/, { files }]],
		ready: LONG_FILENAME,
	},
]
