// Create and edit card for `/slug` agent skills with live body stats.
import type { AgentSkillDto } from '@hare/core'
import { isValidSkillSlug, normalizeSkillSlug } from '@hare/kit/browser'
import { useMutation } from '@tanstack/react-query'
import { memo, useId, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Kbd } from '@/components/ui/kbd'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { saveAgentSkillRequest } from '@/lib/agent-skills'
import { skillBodyStats } from '@/lib/skills-webhooks-ux'

export const SkillEditorCard = memo(function SkillEditorCard({
	orgId,
	agentId,
	existing,
	onCancel,
	onSaved,
}: {
	orgId: string
	agentId: string
	existing?: AgentSkillDto
	onCancel: () => void
	onSaved: () => Promise<void>
}) {
	const id = useId()
	const isEditing = Boolean(existing)
	const [slug, setSlug] = useState(existing?.slug ?? '')
	const [title, setTitle] = useState(existing?.title ?? '')
	const [description, setDescription] = useState(existing?.description ?? '')
	const [body, setBody] = useState(existing?.body ?? '')
	const normalized = isEditing ? (existing?.slug ?? '') : normalizeSkillSlug(slug)
	const stats = useMemo(() => skillBodyStats(body), [body])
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
			toast.success(isEditing ? `Updated /${skill.slug}` : `Saved /${skill.slug}`)
			await onSaved()
		},
		onError: (error) => toast.error(error.message),
	})

	const handleKeyDown = (event: React.KeyboardEvent) => {
		if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
			event.preventDefault()
			event.stopPropagation()
			if (valid && !save.isPending) save.mutate()
			return
		}
		if (event.key === 'Escape' && !save.isPending) {
			event.stopPropagation()
			onCancel()
		}
	}

	return (
		<Card size="sm" onKeyDown={handleKeyDown}>
			<CardHeader>
				<CardTitle className="text-sm">
					{isEditing ? `Edit /${existing?.slug}` : 'New skill'}
				</CardTitle>
			</CardHeader>
			<CardContent>
				<FieldGroup>
					{!isEditing && (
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
					)}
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
						<div className="flex items-center justify-between gap-2">
							<FieldLabel htmlFor={`${id}-body`}>Markdown instructions</FieldLabel>
							<span className="text-muted-foreground text-xs tabular-nums">
								{stats.lines} {stats.lines === 1 ? 'line' : 'lines'} · {stats.chars} chars
							</span>
						</div>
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
							{isEditing ? 'Save changes' : 'Save skill'}
							<Kbd aria-hidden="true" className="hidden sm:inline-flex">
								⌘S
							</Kbd>
						</Button>
						<Button type="button" size="sm" variant="ghost" onClick={onCancel}>
							Cancel
						</Button>
					</Field>
				</FieldGroup>
			</CardContent>
		</Card>
	)
})
