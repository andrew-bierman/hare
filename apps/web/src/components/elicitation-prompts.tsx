// The questions a connected MCP server is waiting on (`elicitation/create`): a form, or a page to open.
// The agent sends the whole waiting list on every change; answers go back over the same socket.
import type { ElicitationField, ElicitationPrompt } from '@hare/definition'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MessageCircleQuestionIcon } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { toast } from 'sonner'
import {
	Confirmation,
	ConfirmationAction,
	ConfirmationActions,
	ConfirmationTitle,
} from '@/components/ai-elements/confirmation'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { type Draft, draftContent, elicitationsFromFrame, initialDraft } from '@/lib/elicitation-ui'
import { type ElicitationAnswer, useHareAgent } from '@/lib/hare-chat'
import { callQuery, httpsUrl } from '@/lib/hare-chat-helpers'

const INPUT_TYPES = { email: 'email', uri: 'url', date: 'date', 'date-time': 'datetime-local' }

function ScalarInputControl({
	id,
	field,
	text,
	onChange,
}: {
	id: string
	field: Exclude<ElicitationField, { type: 'boolean' | 'multiselect' | 'select' }>
	text: string
	onChange: (value: Draft[string]) => void
}) {
	if (field.type !== 'text') {
		return (
			<Input
				id={id}
				required={field.required}
				type="number"
				step={field.type === 'number' ? 'any' : undefined}
				min={field.minimum}
				max={field.maximum}
				value={text}
				onChange={(e) => onChange(e.target.value)}
			/>
		)
	}
	return (
		<Input
			id={id}
			required={field.required}
			type={field.format ? INPUT_TYPES[field.format] : 'text'}
			minLength={field.minLength}
			maxLength={field.maxLength}
			value={text}
			onChange={(e) => onChange(e.target.value)}
		/>
	)
}

function FieldControl({
	id,
	field,
	value,
	onChange,
}: {
	id: string
	field: ElicitationField
	value: Draft[string] | undefined
	onChange: (value: Draft[string]) => void
}) {
	if (field.type === 'boolean') {
		return (
			<input
				id={id}
				type="checkbox"
				aria-label={field.label}
				className="size-4 self-start"
				checked={value === true}
				onChange={(e) => onChange(e.target.checked)}
			/>
		)
	}
	if (field.type === 'multiselect') {
		const chosen = Array.isArray(value) ? value : []
		const chosenSet = new Set(chosen)
		return (
			<div id={id} className="flex flex-col gap-1">
				{field.options.map((option) => (
					<label key={option.value} className="flex items-center gap-2">
						<input
							type="checkbox"
							className="size-4"
							checked={chosenSet.has(option.value)}
							onChange={(e) =>
								onChange(
									e.target.checked
										? [...chosen, option.value]
										: chosen.filter((v) => v !== option.value),
								)
							}
						/>
						{option.label}
					</label>
				))}
			</div>
		)
	}
	const text = typeof value === 'string' ? value : ''
	if (field.type === 'select') {
		return (
			<select
				id={id}
				aria-label={field.label}
				required={field.required}
				className="h-8 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base md:text-sm dark:bg-input/30"
				value={text}
				onChange={(e) => onChange(e.target.value)}
			>
				<option value="">Choose…</option>
				{field.options.map((option) => (
					<option key={option.value} value={option.value}>
						{option.label}
					</option>
				))}
			</select>
		)
	}
	return <ScalarInputControl id={id} field={field} text={text} onChange={onChange} />
}

/** One waiting question. Everything the server wrote is shown as plain text. */
export function ElicitationPromptView({
	prompt,
	pending = false,
	onAnswer,
}: {
	prompt: ElicitationPrompt
	pending?: boolean
	onAnswer: (answer: ElicitationAnswer) => void
}) {
	const id = useId()
	const [draft, setDraft] = useState<Draft>(() =>
		prompt.mode === 'form' ? initialDraft(prompt.fields) : {},
	)
	const url = prompt.mode === 'url' ? httpsUrl(prompt.url) : null
	const decline = (
		<ConfirmationAction
			variant="outline"
			disabled={pending}
			onClick={() => onAnswer({ action: 'decline' })}
		>
			Decline
		</ConfirmationAction>
	)
	return (
		<Confirmation approval={{ id: prompt.id }} state="approval-requested">
			<ConfirmationTitle>
				<span className="flex items-center gap-2 font-medium text-foreground">
					<MessageCircleQuestionIcon className="size-4 shrink-0" />
					{prompt.server} is asking
				</span>
			</ConfirmationTitle>
			<div className="flex min-w-0 flex-col gap-2 text-sm">
				<p className="whitespace-pre-wrap break-words">{prompt.message}</p>
				{prompt.mode === 'url' ? (
					<>
						<p className="break-all">
							Opens <strong>{url ? new URL(url).host : 'an invalid address'}</strong>: {prompt.url}
						</p>
						<ConfirmationActions>
							{decline}
							<ConfirmationAction
								disabled={pending || !url}
								onClick={() => {
									if (!url) return
									window.open(url, '_blank', 'noopener,noreferrer')
									onAnswer({ action: 'accept' })
								}}
							>
								Open page
							</ConfirmationAction>
						</ConfirmationActions>
					</>
				) : (
					<form
						className="flex w-full flex-col gap-3"
						onSubmit={(e) => {
							e.preventDefault()
							onAnswer({ action: 'accept', content: draftContent(prompt.fields, draft) })
						}}
					>
						<FieldGroup className="max-h-64 gap-3 overflow-y-auto">
							{prompt.fields.map((field) => (
								<Field key={field.key}>
									<FieldLabel htmlFor={`${id}-${field.key}`}>
										{field.label}
										{!field.required && ' (optional)'}
									</FieldLabel>
									<FieldControl
										id={`${id}-${field.key}`}
										field={field}
										value={draft[field.key]}
										onChange={(value) => setDraft((all) => ({ ...all, [field.key]: value }))}
									/>
									{field.description && <FieldDescription>{field.description}</FieldDescription>}
								</Field>
							))}
						</FieldGroup>
						<p className="text-xs">
							Your answer goes to {prompt.server}. Don't enter passwords, keys or card numbers.
						</p>
						<ConfirmationActions>
							{decline}
							<ConfirmationAction type="submit" disabled={pending}>
								Send
							</ConfirmationAction>
						</ConfirmationActions>
					</form>
				)}
			</div>
		</Confirmation>
	)
}

export function ElicitationPrompts() {
	const hare = useHareAgent()
	const { agent } = hare
	const queryClient = useQueryClient()
	const { data } = useQuery(callQuery(hare, 'getElicitations'))
	useEffect(() => {
		const onMessage = (event: MessageEvent) => {
			const pending = elicitationsFromFrame(event.data)
			if (pending) queryClient.setQueryData(['hare-chat', hare.agentId, 'getElicitations'], pending)
		}
		agent.addEventListener('message', onMessage)
		return () => agent.removeEventListener('message', onMessage)
	}, [agent, hare.agentId, queryClient])
	const answer = useMutation({
		mutationFn: ({ id, ...reply }: ElicitationAnswer & { id: string }) =>
			agent.stub.answerElicitation(id, reply),
		onSuccess: () => {
			void queryClient.invalidateQueries({
				queryKey: ['hare-chat', hare.agentId, 'getElicitations'],
			})
		},
		onError: (error) => toast.error(error.message),
	})
	if (!data?.length) return null
	return (
		<div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 pb-2">
			{data.map((prompt) => (
				<ElicitationPromptView
					key={prompt.id}
					prompt={prompt}
					pending={answer.isPending}
					onAnswer={(reply) => answer.mutate({ id: prompt.id, ...reply })}
				/>
			))}
		</div>
	)
}
