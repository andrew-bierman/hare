// Agent-authored (and admin-curated) `/slug` markdown skills manager in Agent Settings.
import type { AgentSkillDto } from '@hare/core'
import { SKILL_ARCHIVE_AFTER_DAYS, type SkillStatus } from '@hare/kit/browser'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
	ArchiveIcon,
	CheckIcon,
	ChevronDownIcon,
	CopyIcon,
	PencilIcon,
	PlusIcon,
	RotateCcwIcon,
	SearchIcon,
	SparklesIcon,
} from 'lucide-react'
import { memo, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { SkillEditorCard } from '@/components/agent-skill-editor'
import { LoadError } from '@/components/load-error'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { FieldDescription, FieldLegend, FieldSet } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import {
	agentSkillsQuery,
	archiveAgentSkillRequest,
	saveAgentSkillRequest,
} from '@/lib/agent-skills'
import { formatLocalDate } from '@/lib/local-time'
import {
	countSkillsByAuthor,
	filterSkills,
	type SkillAuthorFilter,
	skillBodyStats,
} from '@/lib/skills-webhooks-ux'
import { useCopyFeedback } from '@/lib/use-copy-feedback'

export function AgentSkills({
	orgId,
	agentId,
	canEdit,
}: {
	orgId: string
	agentId: string
	canEdit: boolean
}) {
	const [filter, setFilter] = useState<SkillStatus>('active')
	const [authorFilter, setAuthorFilter] = useState<SkillAuthorFilter>('all')
	const [searchQuery, setSearchQuery] = useState('')
	const [creating, setCreating] = useState(false)
	const [editingSlug, setEditingSlug] = useState<string | null>(null)
	const queryClient = useQueryClient()
	const query = useQuery(agentSkillsQuery(orgId, agentId, filter))
	const invalidate = () =>
		queryClient.invalidateQueries({ queryKey: ['agents', orgId, agentId, 'skills'] })

	const archive = useMutation({
		mutationFn: (slug: string) => archiveAgentSkillRequest({ orgId, agentId, slug }),
		onSuccess: async ({ slug }) => {
			if (editingSlug === slug) setEditingSlug(null)
			toast.success(`Archived /${slug}`)
			await invalidate()
		},
		onError: (error) => toast.error(error.message),
	})

	const restore = useMutation({
		mutationFn: (skill: AgentSkillDto) =>
			saveAgentSkillRequest({
				orgId,
				agentId,
				slug: skill.slug,
				body: { title: skill.title, description: skill.description, body: skill.body },
			}),
		onSuccess: async ({ skill }) => {
			toast.success(`Restored /${skill.slug}`)
			await invalidate()
		},
		onError: (error) => toast.error(error.message),
	})

	const skills = useMemo(() => query.data?.skills ?? [], [query.data?.skills])
	const authorCounts = useMemo(() => countSkillsByAuthor(skills), [skills])
	const visibleSkills = useMemo(
		() => filterSkills(skills, { query: searchQuery, author: authorFilter }),
		[skills, searchQuery, authorFilter],
	)
	const hasActiveFilters = searchQuery.trim().length > 0 || authorFilter !== 'all'

	return (
		<FieldSet>
			<FieldLegend>Skills</FieldLegend>
			<FieldDescription>
				Reusable markdown workflows invocable with <span className="font-mono">/slug</span> in chat.
				Agents can author skills with <span className="font-mono">save_skill</span>; unused skills
				archive automatically after {SKILL_ARCHIVE_AFTER_DAYS} days.
			</FieldDescription>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex items-center gap-1">
					<Button
						type="button"
						size="xs"
						variant={filter === 'active' ? 'secondary' : 'ghost'}
						onClick={() => {
							setFilter('active')
							setEditingSlug(null)
						}}
					>
						Active
					</Button>
					<Button
						type="button"
						size="xs"
						variant={filter === 'archived' ? 'secondary' : 'ghost'}
						onClick={() => {
							setFilter('archived')
							setEditingSlug(null)
						}}
					>
						Archived
					</Button>
				</div>
				{canEdit && !creating && (
					<Button
						type="button"
						size="xs"
						variant="outline"
						onClick={() => {
							setEditingSlug(null)
							setCreating(true)
						}}
					>
						<PlusIcon />
						New skill
					</Button>
				)}
			</div>

			{skills.length > 0 && (
				<div className="flex flex-wrap items-center gap-2">
					<div className="relative min-w-44 flex-1">
						<SearchIcon
							aria-hidden="true"
							className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
						/>
						<Input
							value={searchQuery}
							onChange={(e) => setSearchQuery(e.target.value)}
							placeholder="Search skills by /slug, title, or body…"
							aria-label="Search skills"
							className="h-8 pl-8 text-sm"
						/>
					</div>
					{authorCounts.agent > 0 && authorCounts.user > 0 && (
						<div
							className="flex items-center gap-1"
							role="group"
							aria-label="Filter skills by author"
						>
							{(
								[
									['all', `All (${authorCounts.all})`],
									['agent', `Agent (${authorCounts.agent})`],
									['user', `Admin (${authorCounts.user})`],
								] as const
							).map(([value, label]) => (
								<Button
									key={value}
									type="button"
									size="xs"
									variant={authorFilter === value ? 'secondary' : 'outline'}
									aria-pressed={authorFilter === value}
									onClick={() => setAuthorFilter(value)}
								>
									{label}
								</Button>
							))}
						</div>
					)}
				</div>
			)}

			{creating && canEdit && (
				<SkillEditorCard
					orgId={orgId}
					agentId={agentId}
					onCancel={() => setCreating(false)}
					onSaved={async () => {
						setCreating(false)
						setFilter('active')
						await invalidate()
					}}
				/>
			)}

			{query.isPending ? (
				<Skeleton className="h-28 w-full" />
			) : query.isError ? (
				<LoadError title="Could not load skills" query={query} />
			) : skills.length === 0 ? (
				<FieldDescription>
					{filter === 'active'
						? 'No active skills yet. Ask this agent to save a reusable workflow, or create one here.'
						: 'No archived skills.'}
				</FieldDescription>
			) : visibleSkills.length === 0 ? (
				<div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed px-3 py-2 text-muted-foreground text-xs">
					<span>No skills match your search or author filter.</span>
					{hasActiveFilters && (
						<Button
							type="button"
							size="xs"
							variant="outline"
							onClick={() => {
								setSearchQuery('')
								setAuthorFilter('all')
							}}
						>
							Clear filters
						</Button>
					)}
				</div>
			) : (
				<div className="flex flex-col gap-2">
					{visibleSkills.map((skill) =>
						editingSlug === skill.slug && canEdit ? (
							<SkillEditorCard
								key={skill.id}
								orgId={orgId}
								agentId={agentId}
								existing={skill}
								onCancel={() => setEditingSlug(null)}
								onSaved={async () => {
									setEditingSlug(null)
									await invalidate()
								}}
							/>
						) : (
							<SkillRowCard
								key={skill.id}
								skill={skill}
								canEdit={canEdit}
								archiving={archive.isPending && archive.variables === skill.slug}
								restoring={restore.isPending && restore.variables?.slug === skill.slug}
								onEdit={() => {
									setCreating(false)
									setEditingSlug(skill.slug)
								}}
								onArchive={() => archive.mutate(skill.slug)}
								onRestore={() => restore.mutate(skill)}
							/>
						),
					)}
				</div>
			)}
		</FieldSet>
	)
}

const SkillRowCard = memo(function SkillRowCard({
	skill,
	canEdit,
	archiving,
	restoring,
	onEdit,
	onArchive,
	onRestore,
}: {
	skill: AgentSkillDto
	canEdit: boolean
	archiving: boolean
	restoring: boolean
	onEdit: () => void
	onArchive: () => void
	onRestore: () => void
}) {
	const [open, setOpen] = useState(false)
	const { copied, copy } = useCopyFeedback<'cmd' | 'body'>()
	const lastUsed = skill.lastUsedAt ? formatLocalDate(new Date(skill.lastUsedAt)) : 'Never used'
	const stats = useMemo(() => skillBodyStats(skill.body), [skill.body])

	return (
		<Card size="sm">
			<Collapsible open={open} onOpenChange={setOpen}>
				<CardHeader className="grid-cols-[minmax(0,1fr)] gap-1">
					<div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
						<CollapsibleTrigger asChild>
							<button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left">
								<SparklesIcon className="size-3.5 shrink-0 text-muted-foreground" />
								<span
									className="max-w-1/2 shrink-0 truncate font-mono text-xs"
									title={skill.command}
								>
									{skill.command}
								</span>
								<CardTitle className="truncate text-sm" title={skill.title}>
									{skill.title}
								</CardTitle>
								<ChevronDownIcon
									className={`ml-auto size-4 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`}
								/>
							</button>
						</CollapsibleTrigger>
						<div className="flex shrink-0 items-center gap-1 self-end sm:self-auto">
							<Button
								type="button"
								size="xs"
								variant="ghost"
								aria-label={`Copy ${skill.command}`}
								onClick={() =>
									void copy(`${skill.command} `, {
										key: 'cmd',
										errorMessage: 'Could not copy skill command.',
									})
								}
							>
								{copied === 'cmd' ? <CheckIcon /> : <CopyIcon />}
								<span className="hidden sm:inline">{copied === 'cmd' ? 'Copied' : 'Copy'}</span>
							</Button>
							{canEdit && skill.status === 'active' && (
								<Button type="button" size="xs" variant="ghost" onClick={onEdit}>
									<PencilIcon />
									<span className="hidden sm:inline">Edit</span>
								</Button>
							)}
							{canEdit &&
								(skill.status === 'active' ? (
									<Button
										type="button"
										size="xs"
										variant="ghost"
										disabled={archiving}
										onClick={onArchive}
									>
										{archiving ? <Spinner /> : <ArchiveIcon />}
										Archive
									</Button>
								) : (
									<Button
										type="button"
										size="xs"
										variant="outline"
										disabled={restoring}
										onClick={onRestore}
									>
										{restoring ? <Spinner /> : <RotateCcwIcon />}
										Restore
									</Button>
								))}
						</div>
					</div>
					<CardDescription className="flex flex-wrap items-center gap-2 text-xs">
						<span className="min-w-0 wrap-anywhere">{skill.description}</span>
						<Badge variant="outline" className="text-[10px]">
							{skill.authoredBy === 'agent' ? 'Agent-authored' : 'Admin-authored'}
						</Badge>
						<span className="text-muted-foreground">{lastUsed}</span>
					</CardDescription>
				</CardHeader>
				<CollapsibleContent>
					<CardContent className="space-y-2 pt-2">
						<div className="flex items-center justify-between gap-2 text-muted-foreground text-xs">
							<span className="tabular-nums">
								{stats.lines} {stats.lines === 1 ? 'line' : 'lines'} · {stats.chars} chars
							</span>
							<Button
								type="button"
								size="xs"
								variant="ghost"
								onClick={() =>
									void copy(skill.body, {
										key: 'body',
										errorMessage: 'Could not copy skill instructions.',
									})
								}
							>
								{copied === 'body' ? <CheckIcon /> : <CopyIcon />}
								{copied === 'body' ? 'Copied' : 'Copy instructions'}
							</Button>
						</div>
						<pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md border bg-muted/40 p-3 font-mono text-xs">
							{skill.body}
						</pre>
					</CardContent>
				</CollapsibleContent>
			</Collapsible>
		</Card>
	)
})
