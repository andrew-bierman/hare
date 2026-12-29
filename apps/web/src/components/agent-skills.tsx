// Agent-authored (and admin-curated) `/slug` markdown skills manager in Agent Settings.
import type { AgentSkillDto } from '@hare/core'
import {
	isValidSkillSlug,
	normalizeSkillSlug,
	SKILL_ARCHIVE_AFTER_DAYS,
	type SkillStatus,
} from '@hare/kit/browser'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
	ArchiveIcon,
	ChevronDownIcon,
	PlusIcon,
	RotateCcwIcon,
	SearchIcon,
	SparklesIcon,
} from 'lucide-react'
import { memo, useCallback, useId, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { LoadError } from '@/components/load-error'
import { formatLocalDate } from '@/lib/local-time'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
	Field,
	FieldDescription,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import {
	agentSkillsQuery,
	archiveAgentSkillRequest,
	saveAgentSkillRequest,
} from '@/lib/agent-skills'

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
	const [authorFilter, setAuthorFilter] = useState<'all' | 'agent' | 'admin'>('all')
	const [search, setSearch] = useState('')
	const [creating, setCreating] = useState(false)
	const queryClient = useQueryClient()
	const query = useQuery(agentSkillsQuery(orgId, agentId, filter))
	const invalidate = () =>
		queryClient.invalidateQueries({ queryKey: ['agents', orgId, agentId, 'skills'] })
	const prefetchTab = useCallback(
		(status: SkillStatus) => {
			void queryClient.prefetchQuery(agentSkillsQuery(orgId, agentId, status))
		},
		[queryClient, orgId, agentId],
	)

	const archive = useMutation({
		mutationFn: (slug: string) => archiveAgentSkillRequest({ orgId, agentId, slug }),
		onSuccess: async ({ slug }) => {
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
	const filteredSkills = useMemo(() => {
		const q = search.trim().toLowerCase()
		return skills.filter((skill) => {
			if (authorFilter === 'agent' && skill.authoredBy !== 'agent') return false
			if (authorFilter === 'admin' && skill.authoredBy === 'agent') return false
			if (!q) return true
			return (
				skill.command.toLowerCase().includes(q) ||
				skill.title.toLowerCase().includes(q) ||
				skill.description.toLowerCase().includes(q)
			)
		})
	}, [skills, authorFilter, search])

	const handleArchive = useCallback((slug: string) => archive.mutate(slug), [archive])
	const handleRestore = useCallback((skill: AgentSkillDto) => restore.mutate(skill), [restore])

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
						onMouseEnter={() => prefetchTab('active')}
						onFocus={() => prefetchTab('active')}
						onClick={() => setFilter('active')}
					>
						Active
					</Button>
					<Button
						type="button"
						size="xs"
						variant={filter === 'archived' ? 'secondary' : 'ghost'}
						onMouseEnter={() => prefetchTab('archived')}
						onFocus={() => prefetchTab('archived')}
						onClick={() => setFilter('archived')}
					>
						Archived
					</Button>
				</div>
				{canEdit && !creating && (
					<Button type="button" size="xs" variant="outline" onClick={() => setCreating(true)}>
						<PlusIcon />
						New skill
					</Button>
				)}
			</div>

			{creating && canEdit && (
				<NewSkillCard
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
			) : (
				<div className="flex flex-col gap-3">
					{skills.length > 1 && (
						<div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
							<div className="relative max-w-xs flex-1">
								<SearchIcon
									aria-hidden="true"
									className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
								/>
								<Input
									value={search}
									onChange={(e) => setSearch(e.target.value)}
									placeholder="Filter skills by /slug, title, or description…"
									aria-label="Filter skills"
									className="pl-8"
								/>
							</div>
							<div
								className="flex items-center gap-1"
								role="group"
								aria-label="Filter skills by author"
							>
								{(['all', 'agent', 'admin'] as const).map((author) => (
									<Button
										key={author}
										type="button"
										size="xs"
										variant={authorFilter === author ? 'default' : 'outline'}
										aria-pressed={authorFilter === author}
										onClick={() => setAuthorFilter(author)}
									>
										{author === 'all' ? 'All' : author === 'agent' ? 'Agent' : 'Admin'}
									</Button>
								))}
							</div>
						</div>
					)}
					{filteredSkills.length === 0 ? (
						<FieldDescription>No skills match this filter.</FieldDescription>
					) : (
						<div className="flex flex-col gap-2">
							{filteredSkills.map((skill) => (
								<SkillRowCard
									key={skill.id}
									skill={skill}
									canEdit={canEdit}
									archiving={archive.isPending && archive.variables === skill.slug}
									restoring={restore.isPending && restore.variables?.slug === skill.slug}
									onArchive={handleArchive}
									onRestore={handleRestore}
								/>
							))}
						</div>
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
	onArchive,
	onRestore,
}: {
	skill: AgentSkillDto
	canEdit: boolean
	archiving: boolean
	restoring: boolean
	onArchive: (slug: string) => void
	onRestore: (skill: AgentSkillDto) => void
}) {
	const [open, setOpen] = useState(false)
	const lastUsed = skill.lastUsedAt ? formatLocalDate(new Date(skill.lastUsedAt)) : 'Never used'
	return (
		<Card size="sm">
			<Collapsible open={open} onOpenChange={setOpen}>
				<CardHeader className="gap-1">
					<div className="flex items-start justify-between gap-2">
						<CollapsibleTrigger asChild>
							<button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left">
								<SparklesIcon className="size-3.5 shrink-0 text-muted-foreground" />
								<span className="shrink-0 font-mono text-xs">{skill.command}</span>
								<CardTitle className="truncate text-sm">{skill.title}</CardTitle>
								<ChevronDownIcon
									className={`ml-auto size-4 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`}
								/>
							</button>
						</CollapsibleTrigger>
						{canEdit &&
							(skill.status === 'active' ? (
								<Button
									type="button"
									size="xs"
									variant="ghost"
									disabled={archiving}
									onClick={() => onArchive(skill.slug)}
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
									onClick={() => onRestore(skill)}
								>
									{restoring ? <Spinner /> : <RotateCcwIcon />}
									Restore
								</Button>
							))}
					</div>
					<CardDescription className="flex flex-wrap items-center gap-2 text-xs">
						<span>{skill.description}</span>
						<Badge variant="outline" className="text-[10px]">
							{skill.authoredBy === 'agent' ? 'Agent-authored' : 'Admin-authored'}
						</Badge>
						<span className="text-muted-foreground">{lastUsed}</span>
					</CardDescription>
				</CardHeader>
				<CollapsibleContent>
					<CardContent className="pt-2">
						<pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md border bg-muted/40 p-3 font-mono text-xs">
							{skill.body}
						</pre>
					</CardContent>
				</CollapsibleContent>
			</Collapsible>
		</Card>
	)
})

function NewSkillCard({
	orgId,
	agentId,
	onCancel,
	onSaved,
}: {
	orgId: string
	agentId: string
	onCancel: () => void
	onSaved: () => Promise<void>
}) {
	const id = useId()
	const [slug, setSlug] = useState('')
	const [title, setTitle] = useState('')
	const [description, setDescription] = useState('')
	const [body, setBody] = useState('')
	const normalized = normalizeSkillSlug(slug)
	const valid =
		isValidSkillSlug(normalized) &&
		title.trim().length > 0 &&
		description.trim().length > 0 &&
		body.trim().length > 0

	const save = useMutation({
		mutationFn: () =>
			saveAgentSkillRequest({
				orgId,
				agentId,
				slug: normalized,
				body: {
					title: title.trim(),
					description: description.trim(),
					body: body.trim(),
				},
			}),
		onSuccess: async ({ skill }) => {
			toast.success(`Saved /${skill.slug}`)
			await onSaved()
		},
		onError: (error) => toast.error(error.message),
	})

	return (
		<Card size="sm">
			<CardHeader>
				<CardTitle className="text-sm">New skill</CardTitle>
			</CardHeader>
			<CardContent>
				<FieldGroup>
					<Field>
						<FieldLabel htmlFor={`${id}-slug`}>Slash command slug</FieldLabel>
						<Input
							id={`${id}-slug`}
							value={slug}
							placeholder="weekly-status"
							onChange={(e) => setSlug(e.target.value)}
						/>
						<FieldDescription>
							Invoked as <span className="font-mono">/{normalized || 'slug'}</span> in chat.
						</FieldDescription>
					</Field>
					<Field>
						<FieldLabel htmlFor={`${id}-title`}>Title</FieldLabel>
						<Input
							id={`${id}-title`}
							value={title}
							placeholder="Weekly Status"
							onChange={(e) => setTitle(e.target.value)}
						/>
					</Field>
					<Field>
						<FieldLabel htmlFor={`${id}-desc`}>Description</FieldLabel>
						<Input
							id={`${id}-desc`}
							value={description}
							placeholder="Draft a concise weekly status update."
							onChange={(e) => setDescription(e.target.value)}
						/>
					</Field>
					<Field>
						<FieldLabel htmlFor={`${id}-body`}>Markdown instructions</FieldLabel>
						<Textarea
							id={`${id}-body`}
							rows={6}
							value={body}
							placeholder="1. Summarize shipped work&#10;2. List blockers&#10;3. List next priorities"
							onChange={(e) => setBody(e.target.value)}
						/>
					</Field>
					<Field orientation="horizontal">
						<Button
							type="button"
							size="sm"
							disabled={!valid || save.isPending}
							onClick={() => save.mutate()}
						>
							{save.isPending && <Spinner />}
							Save skill
						</Button>
						<Button type="button" size="sm" variant="ghost" onClick={onCancel}>
							Cancel
						</Button>
					</Field>
				</FieldGroup>
			</CardContent>
		</Card>
	)
}
