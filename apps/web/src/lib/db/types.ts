// Row types materialized by Hare's TanStack DB client collections.
import type { OrgRole } from '@hare/core/schemas'
import type { ActivityRun, WorkflowRunView } from '@hare/definition'

export interface AgentRow {
	id: string
	name: string
	templateId: string
	status: 'active' | 'suspended'
	createdAt: string
	modelId: string | null
	timezone: string
}

export interface OrgRow {
	id: string
	name: string
	slug: string
}

export interface MemberRow {
	id: string
	userId: string
	role: OrgRole
	name: string
	email: string
	image: string | null
}

export interface ActivityRunRow extends ActivityRun {
	bucket: 'live' | 'recent'
}

export type WorkflowRunRow = WorkflowRunView
