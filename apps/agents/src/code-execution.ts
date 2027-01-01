// Code execution (`tools.codeExecution`): the model writes JavaScript that runs in a Dynamic Worker with no
// network and calls the agent's tools as `tools.*`. Codemode records every call, pauses the run at a tool that
// needs approval, and replays the record when a person approves.
//
// Think 0.26 deprecates its own `createExecuteTool` in favour of a Workspace codemode backend, but that backend
// leaves approval tools out of the sandbox instead of pausing on them. This builds on `@cloudflare/codemode`
// directly until the replacement can wait for approval.
import {
	type CodemodeRuntimeHandle,
	createCodemodeRuntime,
	DynamicWorkerExecutor,
	type PendingAction,
	type ProxyToolOutput,
} from '@cloudflare/codemode'
import { ToolSetConnector } from '@cloudflare/codemode/ai'
import { truncatePausedExecutionOutput } from '@cloudflare/think/tools/execute'
import { capToolResult, redactToolResult } from '@hare/kit'
import type { Tool, ToolSet } from 'ai'

/** Longest one pass of a run may take, tool calls included; a resumed run starts a new pass. */
const PASS_TIMEOUT_MS = 60_000

/** The runtime's durable name: its paused runs are found again under it after the agent hibernates. */
const RUNTIME_NAME = 'execute'

export interface CodeExecution {
	runtime: CodemodeRuntimeHandle
	tool: Tool
}

export type PersistCodeOutput = (options: {
	output: unknown
	maxChars: number
	toolCallId: string
	toolName: string
}) => unknown

/**
 * Whether a tool's result reports a failure without throwing: an MCP tool answers `isError`, and a code run
 * that threw, timed out or was refused answers `status: "error"`.
 */
export function isToolErrorResult(output: unknown): boolean {
	if (output === null || typeof output !== 'object') return false
	const result = output as { isError?: unknown; status?: unknown; executionId?: unknown }
	return (
		result.isError === true || (result.status === 'error' && typeof result.executionId === 'string')
	)
}

/**
 * A tool as sandboxed code calls it. Codemode passes only the arguments, so this supplies the call options
 * tools read, with an id unique to each call because charges are keyed on it.
 */
export function sandboxTool(options: {
	tool: Tool
	needsApproval: Tool['needsApproval']
	secrets: () => readonly string[]
	/** Runs before each call; throw to refuse it. */
	beforeCall?: () => Promise<void>
	/** Told how each call ended, a refused one included, so activity counts calls the model never sees. */
	onCall?: (call: { failed: boolean }) => void
}): Tool {
	const { tool, needsApproval, secrets, beforeCall, onCall } = options
	const execute = tool.execute
	if (!execute) return tool
	return {
		...tool,
		needsApproval,
		execute: async (input: unknown, callOptions?: { abortSignal?: AbortSignal }) => {
			let failed = true
			try {
				await beforeCall?.()
				const output: unknown = await execute(
					input as never,
					{
						toolCallId: `codemode:${crypto.randomUUID()}`,
						messages: [],
						abortSignal: callOptions?.abortSignal,
					} as unknown as Parameters<typeof execute>[1],
				)
				failed = isToolErrorResult(output)
				return redactToolResult(output, secrets())
			} finally {
				onCall?.({ failed })
			}
		},
	} as Tool
}

/**
 * What a run's output keeps in the thread. The result, logs, and error are redacted and capped like any tool
 * result. The call log stays in the runtime: it repeats every argument and result, uncapped. A paused output
 * keeps its `status` and `executionId` whole, since approving looks the call up by them.
 */
export function executionOutput(options: {
	output: ProxyToolOutput
	maxChars: number
	secrets: readonly string[]
	persistOutput?: PersistCodeOutput
	toolCallId?: string
}): ProxyToolOutput {
	const { calls: _calls, ...output } = options.output
	const clean = (value: unknown, kind: 'result' | 'logs' | 'error') => {
		if (value === undefined) return undefined
		if (options.persistOutput && kind === 'result') {
			return options.persistOutput({
				output: value,
				maxChars: options.maxChars,
				toolCallId: options.toolCallId ?? `codemode:${output.executionId}`,
				toolName: 'execute',
			})
		}
		return capToolResult(redactToolResult(value, options.secrets), options.maxChars)
	}
	if (output.status === 'paused') {
		return truncatePausedExecutionOutput({
			...output,
			pending: redactToolResult(output.pending, options.secrets),
		}) as ProxyToolOutput
	}
	const logs = output.logs?.length ? { logs: [String(clean(output.logs.join('\n'), 'logs'))] } : {}
	return output.status === 'completed'
		? { ...output, ...logs, result: clean(output.result, 'result') }
		: { ...output, ...logs, error: String(clean(output.error, 'error')) }
}

/**
 * Why an approval may not go ahead, or null. A resumed run can pause again under the same execution id, so the
 * approval names the action the person saw; one sent twice or from a stale tab must not approve the next action.
 */
export function approvalProblem(pending: readonly PendingAction[], seq: number | undefined) {
	const waiting = pending[0]
	if (!waiting) return 'This run is no longer waiting for approval.'
	if (waiting.seq !== seq) {
		return 'This run is now waiting on a different action. Review it before approving.'
	}
	return null
}

/** The tools code calls, each told when the `execute` call running its code is stopped. */
function stoppable(tools: ToolSet, stopSignal: () => AbortSignal | undefined): ToolSet {
	const out: ToolSet = {}
	for (const [name, tool] of Object.entries(tools)) {
		const execute = tool.execute
		out[name] = execute
			? ({
					...tool,
					execute: (input: unknown, options: object) =>
						execute(input as never, {
							...(options as Parameters<typeof execute>[1]),
							abortSignal: stopSignal(),
						}),
				} as Tool)
			: tool
	}
	return out
}

/** The codemode runtime over a set of tools, and the `execute` tool the model calls. */
export function createCodeExecution(options: {
	ctx: DurableObjectState
	loader: WorkerLoader
	/** Tools the code may call, already filtered by the agent's policy (`sandboxTool`). */
	tools: ToolSet
	maxChars: number
	secrets: () => readonly string[]
	persistOutput?: PersistCodeOutput
}): CodeExecution {
	const { ctx, loader, tools, maxChars, secrets, persistOutput } = options
	const shape = (output: ProxyToolOutput, toolCallId?: string) =>
		executionOutput({ output, maxChars, secrets: secrets(), persistOutput, toolCallId })
	/** The signals of the `execute` calls running: codemode hands the tools the code calls none. */
	const running = new Set<AbortSignal>()
	/**
	 * Approval-resumed runs in progress. A call cannot be traced to its run, and a resumed one must not be
	 * ended by another run's turn, so while one resumes no call is given a signal.
	 */
	let resuming = 0
	const stopSignal = () => (running.size && !resuming ? AbortSignal.any([...running]) : undefined)
	const runtime = createCodemodeRuntime({
		ctx,
		name: RUNTIME_NAME,
		executor: new DynamicWorkerExecutor({
			loader,
			timeout: PASS_TIMEOUT_MS,
			globalOutbound: null,
		}),
		connectors: [new ToolSetConnector(ctx, { tools: stoppable(tools, stopSignal) })],
	})
	// Think writes what `approve` returns straight into the thread, so shape it here too.
	const approve = runtime.approve.bind(runtime)
	runtime.approve = async (request) => {
		resuming++
		try {
			return shape(await approve(request))
		} finally {
			resuming--
		}
	}

	const names = Object.keys(tools)
	const base = runtime.tool({
		connectorHints: {
			tools: names.length
				? `the agent's tools as async functions, e.g. \`await tools.${names[0]}({ ... })\`. Available: ${names.join(', ')}`
				: 'no tools are available to code right now',
		},
	})
	return {
		runtime,
		tool: {
			...base,
			execute: async (input: { code: string }, callOptions: unknown) => {
				const toolCallId =
					typeof (callOptions as { toolCallId?: unknown } | undefined)?.toolCallId === 'string'
						? (callOptions as { toolCallId: string }).toolCallId
						: undefined
				const signal = (callOptions as { abortSignal?: AbortSignal } | undefined)?.abortSignal
				if (signal) running.add(signal)
				try {
					return shape(await base.execute(input, callOptions), toolCallId)
				} finally {
					if (signal) running.delete(signal)
				}
			},
		} as unknown as Tool,
	}
}
