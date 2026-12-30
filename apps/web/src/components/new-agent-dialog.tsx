// "New agent": a template from the offered registry, a name, and a chat model from the priced catalog.
import { CreateAgentInput } from '@hare/core/schemas'
import { useForm } from '@tanstack/react-form'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { BotOffIcon, PlusIcon, SearchIcon, XIcon } from 'lucide-react'
import { useCallback, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { LoadError } from '@/components/load-error'
import { ModelCombobox } from '@/components/model-combobox'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from '@/components/ui/dialog'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
	FieldTitle,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { agentsQuery, createAgentRequest, newAgentOptionsQuery } from '@/lib/agent-queries'
import { orgByok, orgProviderKeysQuery } from '@/lib/byok'
import { formatTokenPrice } from '@/lib/format'
import { modelSourceLabel } from '@/lib/model-source'
import { browserTimeZone } from '@/lib/usage'
import { cn } from '@/lib/utils'

const MAX_AGENT_NAME_CHARS = 80

export function NewAgentDialog({ orgId }: { orgId: string }) {
	const queryClient = useQueryClient()
	const [open, setOpen] = useState(false)
	const prefetch = useCallback(() => {
		if (!orgId) return
		void queryClient.prefetchQuery(newAgentOptionsQuery(orgId))
		void queryClient.prefetchQuery(orgProviderKeysQuery(orgId))
	}, [queryClient, orgId])
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button size="sm" onMouseEnter={prefetch} onFocus={prefetch}>
					<PlusIcon />
					New agent
				</Button>
			</DialogTrigger>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>New agent</DialogTitle>
					<DialogDescription>
						Start from a template. You can change everything but locked settings later.
					</DialogDescription>
				</DialogHeader>
				{open ? <NewAgentForm orgId={orgId} onCreated={() => setOpen(false)} /> : null}
			</DialogContent>
		</Dialog>
	)
}

function NewAgentForm({ orgId, onCreated }: { orgId: string; onCreated: () => void }) {
	const queryClient = useQueryClient()
	const navigate = useNavigate()
	const options = useQuery(newAgentOptionsQuery(orgId))
	const providerKeys = useQuery(orgProviderKeysQuery(orgId))
	const byok = useMemo(() => orgByok(orgId, providerKeys.data), [orgId, providerKeys.data])
	const [templateSearch, setTemplateSearch] = useState('')
	// Keep auto-syncing the agent's default name as the user browses templates until they type their own.
	const nameCustomizedRef = useRef(false)
	const create = useMutation({
		mutationFn: (data: CreateAgentInput) => createAgentRequest(orgId, data),
		onSuccess: async (created, data) => {
			await queryClient.invalidateQueries({ queryKey: agentsQuery(orgId).queryKey })
			toast.success(`Created ${data.name}`)
			onCreated()
			void navigate({ to: '/chat/$agentId', params: { agentId: created.id }, search: { setup: 1 } })
		},
	})
	const templates = useMemo(() => options.data?.templates ?? [], [options.data?.templates])
	const models = useMemo(() => options.data?.models ?? [], [options.data?.models])
	const modelLabelsById = useMemo(() => new Map(models.map((m) => [m.id, m.label])), [models])
	const listedModels = useMemo(
		() =>
			models.map((m) => ({
				id: m.id,
				label: m.label,
				detail: [modelSourceLabel(m.id), formatTokenPrice(m.price)].filter(Boolean).join(' · '),
			})),
		[models],
	)
	const filteredTemplates = useMemo(() => {
		const q = templateSearch.trim().toLowerCase()
		if (!q) return templates
		return templates.filter(
			(t) => t.title.toLowerCase().includes(q) || t.description.toLowerCase().includes(q),
		)
	}, [templates, templateSearch])
	const first = templates[0]

	const defaultValues: CreateAgentInput = {
		templateId: first?.id ?? '',
		name: first?.title ?? '',
		modelId: first?.modelId ?? '',
		timezone: browserTimeZone(),
	}

	const form = useForm({
		defaultValues,
		validators: { onSubmit: CreateAgentInput },
		onSubmit: ({ value }) => create.mutateAsync(value).catch(() => undefined),
	})

	if (options.isPending)
		return (
			<FieldGroup>
				<Skeleton className="h-20 w-full" />
				<Skeleton className="h-9 w-full" />
				<Skeleton className="h-9 w-full" />
			</FieldGroup>
		)
	if (options.isError)
		return <LoadError title="Could not load templates and models" query={options} />
	// The catalog fills from Workers AI on a schedule; an empty one has nothing to pick yet.
	if (models.length === 0)
		return (
			<Empty>
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<BotOffIcon />
					</EmptyMedia>
					<EmptyTitle>No models available yet</EmptyTitle>
					<EmptyDescription>
						Hare is still loading its model catalog. Try again in a few minutes.
					</EmptyDescription>
				</EmptyHeader>
			</Empty>
		)

	return (
		<form
			id="new-agent"
			onSubmit={(event) => {
				event.preventDefault()
				void form.handleSubmit()
			}}
		>
			{/* shadcn's scrollable dialog: the fields scroll, the header and footer stay put (phones). */}
			<div className="-mx-4 max-h-[50vh] overflow-y-auto px-4">
				<FieldGroup>
					<form.Field name="templateId">
						{(field) => (
							<FieldSet>
								<div className="flex items-center justify-between gap-2">
									<FieldLegend variant="label">Template</FieldLegend>
									{templates.length > 4 && (
										<span className="text-muted-foreground text-xs tabular-nums">
											{filteredTemplates.length} of {templates.length}
										</span>
									)}
								</div>
								{templates.length > 4 && (
									<div className="mb-2 flex items-center gap-1.5">
										<div className="relative flex-1">
											<SearchIcon
												aria-hidden="true"
												className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
											/>
											<Input
												value={templateSearch}
												onChange={(e) => setTemplateSearch(e.target.value)}
												placeholder="Filter templates…"
												aria-label="Filter templates"
												className="pl-8"
											/>
										</div>
										{templateSearch && (
											<Button
												type="button"
												size="icon-xs"
												variant="ghost"
												aria-label="Clear template filter"
												onClick={() => setTemplateSearch('')}
											>
												<XIcon aria-hidden="true" className="size-3.5" />
											</Button>
										)}
									</div>
								)}
								{filteredTemplates.length === 0 ? (
									<div className="flex items-center justify-between gap-2">
										<FieldDescription>No templates match this filter.</FieldDescription>
										<Button
											type="button"
											size="xs"
											variant="outline"
											onClick={() => setTemplateSearch('')}
										>
											Clear filter
										</Button>
									</div>
								) : (
									<RadioGroup
										value={field.state.value}
										onValueChange={(id) => {
											field.handleChange(id)
											const template = templates.find((t) => t.id === id)
											if (!template) return
											if (template.modelId) form.setFieldValue('modelId', template.modelId)
											if (!nameCustomizedRef.current || !form.state.values.name.trim()) {
												form.setFieldValue('name', template.title)
											}
										}}
									>
										{filteredTemplates.map((template) => {
											const defaultModelLabel = template.modelId
												? modelLabelsById.get(template.modelId)
												: undefined
											return (
												<FieldLabel key={template.id} htmlFor={`template-${template.id}`}>
													<Field orientation="horizontal">
														<FieldContent>
															<div className="flex flex-wrap items-center gap-1.5">
																<FieldTitle>{template.title}</FieldTitle>
																{defaultModelLabel && (
																	<Badge variant="secondary" className="font-normal text-[10px]">
																		{defaultModelLabel}
																	</Badge>
																)}
															</div>
															<FieldDescription>{template.description}</FieldDescription>
														</FieldContent>
														<RadioGroupItem value={template.id} id={`template-${template.id}`} />
													</Field>
												</FieldLabel>
											)
										})}
									</RadioGroup>
								)}
								<FieldError errors={field.state.meta.errors} />
							</FieldSet>
						)}
					</form.Field>
					<form.Field name="name">
						{(field) => {
							const len = field.state.value.length
							const nearLimit = len >= Math.floor(MAX_AGENT_NAME_CHARS * 0.85)
							return (
								<Field data-invalid={!field.state.meta.isValid || undefined}>
									<div className="flex items-center justify-between gap-2">
										<FieldLabel htmlFor="agent-name">Name</FieldLabel>
										<span
											className={cn(
												'font-mono text-[11px] tabular-nums',
												nearLimit ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground',
											)}
										>
											{len} / {MAX_AGENT_NAME_CHARS}
										</span>
									</div>
									<Input
										id="agent-name"
										value={field.state.value}
										onBlur={field.handleBlur}
										onChange={(event) => {
											nameCustomizedRef.current = event.target.value.trim().length > 0
											field.handleChange(event.target.value)
										}}
										aria-invalid={!field.state.meta.isValid}
										maxLength={MAX_AGENT_NAME_CHARS}
										autoComplete="off"
									/>
									<FieldError errors={field.state.meta.errors} />
								</Field>
							)
						}}
					</form.Field>
					<form.Field name="modelId">
						{(field) => (
							<Field data-invalid={!field.state.meta.isValid || undefined}>
								<FieldLabel htmlFor="agent-model">Model</FieldLabel>
								<ModelCombobox
									id="agent-model"
									kind="chat"
									value={field.state.value}
									models={listedModels}
									byokModels={options.data.byokModels}
									byok={byok}
									onChange={field.handleChange}
									modal
								/>
								<FieldDescription>
									Prices are catalog rates, before any markup your organization is charged. A model
									on your own provider key is billed by its provider. The list is only suggestions:
									you can type any model ID your keys can use.
								</FieldDescription>
								<FieldError errors={field.state.meta.errors} />
							</Field>
						)}
					</form.Field>
					{create.isError ? <FieldError>{create.error.message}</FieldError> : null}
				</FieldGroup>
			</div>
			<DialogFooter className="mt-6">
				<DialogClose asChild>
					<Button variant="outline" type="button">
						Cancel
					</Button>
				</DialogClose>
				<form.Subscribe selector={(state) => state.isSubmitting}>
					{(submitting) => (
						<Button type="submit" disabled={submitting}>
							{submitting ? <Spinner /> : null}
							Create agent
						</Button>
					)}
				</form.Subscribe>
			</DialogFooter>
		</form>
	)
}
