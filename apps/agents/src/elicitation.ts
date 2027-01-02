// Prompts an MCP server is waiting on in one member's thread. Held in memory only, like the SDK's
// handlers: the tool call that asked is pending in this isolate, and answers are never stored or logged.
import {
	ELICITATION_TIMEOUT_MS,
	type ElicitationAction,
	type ElicitationContent,
	type ElicitationPrompt,
	type ElicitationRequest,
	elicitationContent,
} from '@hare/definition'
import { describeError } from './describe-error'

/** One thread never has more prompts than this waiting; a server asking for more is refused. */
const MAX_PENDING = 5

// A type alias, not an interface: the SDK's result type has an index signature.
export type ElicitationReply = {
	action: ElicitationAction
	content?: ElicitationContent
}

export interface ElicitationAnswer {
	action: ElicitationAction
	content?: unknown
}

export class ElicitationBroker {
	#pending = new Map<
		string,
		{
			prompt: ElicitationPrompt
			/** The tool call that asked, when known. */
			owner: string | undefined
			settle: (r: ElicitationReply, publish?: boolean) => boolean
		}
	>()

	constructor(
		private options: {
			/** Whether a client that can show prompts is connected. */
			canPrompt: () => boolean
			publish: (pending: ElicitationPrompt[]) => void
		},
	) {}

	list(): ElicitationPrompt[] {
		const out: ElicitationPrompt[] = []
		for (const entry of this.#pending.values()) out.push(entry.prompt)
		return out
	}

	/** Shows the prompt and resolves with the answer; `cancel` when nobody can or does answer. */
	ask({
		server,
		request,
		signal,
		owner,
	}: {
		server: string
		request: ElicitationRequest
		signal?: AbortSignal
		owner?: string
	}): Promise<ElicitationReply> {
		if (signal?.aborted || this.#pending.size >= MAX_PENDING || !this.options.canPrompt()) {
			return Promise.resolve({ action: 'cancel' })
		}
		const id = crypto.randomUUID()
		return new Promise((resolve) => {
			const cancel = () => settle({ action: 'cancel' })
			const timer = setTimeout(cancel, ELICITATION_TIMEOUT_MS)
			const settle = (reply: ElicitationReply, shouldPublish = true): boolean => {
				if (!this.#pending.delete(id)) return false
				clearTimeout(timer)
				signal?.removeEventListener('abort', cancel)
				resolve(reply)
				if (shouldPublish) this.#publish()
				return true
			}
			signal?.addEventListener('abort', cancel)
			const prompt = { ...request, id, server, expiresAt: Date.now() + ELICITATION_TIMEOUT_MS }
			this.#pending.set(id, { prompt, owner, settle })
			this.#publish()
		})
	}

	/** A client that cannot be told must not strand the prompt or the tool call waiting on it. */
	#publish() {
		try {
			this.options.publish(this.list())
		} catch (error) {
			console.error('Telling the client about its prompts failed', describeError(error))
		}
	}

	/** Throws when the prompt is gone or a form answer doesn't fit what was asked. */
	answer(id: string, { action, content }: ElicitationAnswer) {
		const entry = this.#pending.get(id)
		if (!entry) throw new Error('This request is no longer waiting for an answer')
		if (action !== 'accept' || entry.prompt.mode === 'url') {
			entry.settle({ action })
			return
		}
		const checked = elicitationContent(entry.prompt.fields, content)
		if (!checked.ok) throw new Error(checked.problem)
		entry.settle({ action, content: checked.content })
	}

	/** Cancels what the call `owner` is waiting on, e.g. when it is stopped. Other calls' prompts stay. */
	cancel(owner: string) {
		let cancelled = false
		for (const entry of [...this.#pending.values()]) {
			if (entry.owner === owner && entry.settle({ action: 'cancel' }, false)) {
				cancelled = true
			}
		}
		if (cancelled) this.#publish()
	}
}
