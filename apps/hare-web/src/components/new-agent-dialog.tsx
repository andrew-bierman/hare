// "New agent": a template from the offered registry, a name, and a chat model from the priced catalog.
import { CreateAgentInput } from '@hare/core/schemas'
import { useForm } from '@tanstack/react-form'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { BotOffIcon, CheckIcon, ChevronsUpDownIcon, PlusIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from '@/components/ui/command'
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
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { agentsQuery, createAgentRequest, newAgentOptionsQuery } from '@/lib/agent-queries'
import { customModelCandidate } from '@/lib/byok'
import { formatTokenPrice } from '@/lib/format'
import { modelSourceLabel } from '@/lib/model-source'
import { browserTimeZone } from '@/lib/usage'

export function NewAgentDialog({ orgId }: { orgId: string }) {
	const [open, setOpen] = useState(false)
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button size="sm">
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
	const create = useMutation({
		mutationFn: (data: CreateAgentInput) => createAgentRequest(orgId, data),
		onSuccess: async (created, data) => {
			await queryClient.invalidateQueries({ queryKey: agentsQuery(orgId).queryKey })
			toast.success(`Created ${data.name}`)
			onCreated()
			void navigate({ to: '/chat/$agentId', params: { agentId: created.id }, search: { setup: 1 } })
		},
	})
	const templates = options.data?.templates ?? []
	const models = options.data?.models ?? []
	const first = templates[0]

	const form = useForm({
		defaultValues: {
			templateId: first?.id ?? '',
			name: first?.title ?? '',
			modelId: first?.modelId ?? '',
			timezone: browserTimeZone(),
		} satisfies CreateAgentInput as CreateAgentInput,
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
		return <FieldError>Could not load templates and models: {options.error.message}</FieldError>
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
								<FieldLegend variant="label">Template</FieldLegend>
								<RadioGroup
									value={field.state.value}
									onValueChange={(id) => {
										field.handleChange(id)
										const template = templates.find((t) => t.id === id)
										if (template?.modelId) form.setFieldValue('modelId', template.modelId)
									}}
								>
									{templates.map((template) => (
										<FieldLabel key={template.id} htmlFor={`template-${template.id}`}>
											<Field orientation="horizontal">
												<FieldContent>
													<FieldTitle>{template.title}</FieldTitle>
													<FieldDescription>{template.description}</FieldDescription>
												</FieldContent>
												<RadioGroupItem value={template.id} id={`template-${template.id}`} />
											</Field>
										</FieldLabel>
									))}
								</RadioGroup>
								<FieldError errors={field.state.meta.errors} />
							</FieldSet>
						)}
					</form.Field>
					<form.Field name="name">
						{(field) => (
							<Field data-invalid={!field.state.meta.isValid || undefined}>
								<FieldLabel htmlFor="agent-name">Name</FieldLabel>
								<Input
									id="agent-name"
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => field.handleChange(event.target.value)}
									aria-invalid={!field.state.meta.isValid}
									maxLength={80}
									autoComplete="off"
								/>
								<FieldError errors={field.state.meta.errors} />
							</Field>
						)}
					</form.Field>
					<form.Field name="modelId">
						{(field) => (
							<Field data-invalid={!field.state.meta.isValid || undefined}>
								<FieldLabel htmlFor="agent-model">Model</FieldLabel>
								<ModelCombobox
									models={models}
									value={field.state.value}
									onChange={field.handleChange}
								/>
								<FieldDescription>
									Workers AI and AI Gateway models that call tools. Prices are catalog rates, before
									any markup your organization is charged.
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

type Model = { id: string; label: string; price: { input: number; output: number } }

// shadcn Combobox: Popover + Command.
function ModelCombobox(props: { models: Model[]; value: string; onChange: (id: string) => void }) {
	const [open, setOpen] = useState(false)
	const [search, setSearch] = useState('')
	const selected = props.models.find((m) => m.id === props.value)
	const customCandidate = customModelCandidate(search, props.models)
	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				setOpen(next)
				if (!next) setSearch('')
			}}
			modal
		>
			<PopoverTrigger asChild>
				<Button
					id="agent-model"
					variant="outline"
					role="combobox"
					aria-expanded={open}
					className="w-full justify-between font-normal"
				>
					<span className="truncate">
						{selected ? selected.label : props.value || 'Select a model'}
					</span>
					<ChevronsUpDownIcon className="shrink-0 opacity-50" />
				</Button>
			</PopoverTrigger>
			<PopoverContent className="w-(--radix-popover-trigger-width) p-0" align="start">
				<Command>
					<CommandInput
						placeholder="Search or enter model ID..."
						value={search}
						onValueChange={setSearch}
						className="text-base md:text-sm"
					/>
					<CommandList>
						<CommandEmpty>{customCandidate ? null : 'No model found.'}</CommandEmpty>
						{customCandidate && (
							<CommandGroup>
								<CommandItem
									key={`custom:${customCandidate}`}
									value={customCandidate}
									keywords={[search]}
									onSelect={() => {
										props.onChange(customCandidate)
										setSearch('')
										setOpen(false)
									}}
								>
									<div className="flex min-w-0 flex-1 flex-col">
										<span className="truncate">Use custom model: {customCandidate}</span>
										<span className="truncate text-xs text-muted-foreground">Custom model ID</span>
									</div>
									<CheckIcon
										className={
											customCandidate === props.value
												? 'ml-auto shrink-0'
												: 'ml-auto shrink-0 opacity-0'
										}
									/>
								</CommandItem>
							</CommandGroup>
						)}
						<CommandGroup>
							{props.models.map((model) => (
								<CommandItem
									key={model.id}
									value={`${model.label} ${model.id}`}
									onSelect={() => {
										props.onChange(model.id)
										setOpen(false)
									}}
								>
									<div className="flex min-w-0 flex-1 flex-col">
										<span className="truncate">{model.label}</span>
										<span className="truncate text-xs text-muted-foreground">
											{[modelSourceLabel(model.id), formatTokenPrice(model.price)]
												.filter(Boolean)
												.join(' · ')}
										</span>
									</div>
									<CheckIcon
										className={
											model.id === props.value ? 'ml-auto shrink-0' : 'ml-auto shrink-0 opacity-0'
										}
									/>
								</CommandItem>
							))}
						</CommandGroup>
					</CommandList>
				</Command>
			</PopoverContent>
		</Popover>
	)
}
