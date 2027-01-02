// What the test Worker's stub models answer to. Kept apart from worker.ts: a test file that imports the
// agent's module graph overflows the vitest pool's socket, so tests reach the stub through the agent.
export const STUB_REPLY = ['Hello ', 'from Hare.']
/** Replies `model:<id>` of the model that answered. */
export const WHICH_MODEL = 'which model'
/** The chat model fails before answering; the fallback answers, as the gateway provider does. */
export const PRIMARY_DOWN = 'primary model is down'
/** A long reply, one delta every 50 ms, so a second message arrives while it runs. */
export const SLOW_WORD = 'slowly'
/** A reply of several sentences, one every 400 ms, so speech can start before it is written. */
export const SENTENCES_WORD = 'sentence by sentence'
/** The step reports a huge input, as a JSON-heavy thread does in production. */
export const BIG_INPUT_WORD = 'hugeprompt'
export const STUB_SUMMARY = 'Summary of the earlier conversation.'
/** A model the fake binding never answers in time: it fails once the gateway's request timeout passes. */
export const HUNG_MODEL = '@cf/test/hung'
/** Prefix that asks the stub model to invoke a tool (`call:<name>:<json>`) and then echo its result. */
export const TOOL_CALL_PREFIX = 'call:'
/** Prefix that asks the stub model to invoke several tools in one step (`calls:<json array>`). */
export const TOOL_CALLS_PREFIX = 'calls:'
/** The stub model thinks out loud (reasoning parts) before answering. */
export const REASONING_WORD = 'think first'
/** The stub model fails mid-turn with no fallback, so the turn ends in an error frame. */
export const FAIL_WORD = 'fail this turn'
/** The stub model keeps calling a tool on every step, unless the provider is told toolChoice is none. */
export const TOOL_LOOP_WORD = 'loop tools until the step limit'
/** The stub model keeps calling web_search on every step, unless the provider is told toolChoice is none. */
export const WEB_SEARCH_LOOP_WORD = 'loop web search until stopped'
/** The stub model answers with the rest of the message, so a test sees what one step passed to the next. */
export const ECHO_PREFIX = 'echo:'
/** The stub model fails the first turn that carries this whole message and answers any later one. */
export const FAIL_ONCE_PREFIX = 'fail once:'
/** The stub model calls a tool, then fails the first time it reads the result: a failed turn that was charged. */
export const FAIL_AFTER_TOOL_PREFIX = 'fail after a tool:'
/** The stub model answers with a JSON object larger than a workflow step may keep. */
export const BIG_JSON_WORD = 'answer with big json'
/** The rest is a JSON list of `<name>:<json>` calls: the stub model makes one per step, whatever the last answered. */
export const SCRIPT_PREFIX = 'script:'
