// The Chat tab's Conversation section fields. Bounds and defaults mirror AgentDefinitionV1's loop
// schema; values are stored in schema units and shown through `scale` (1000 shows ms as seconds).
export const LOOP_FIELDS = {
	maxSteps: {
		label: 'Steps per turn',
		hint: 'Model calls and tool rounds, 1–200.',
		min: 1,
		max: 200,
		step: 1,
		scale: 1,
	},
	stallTimeoutMs: {
		label: 'Stall timeout (seconds)',
		hint: 'A turn with no progress for 10–1800 seconds is stopped.',
		min: 10_000,
		max: 1_800_000,
		step: 5_000,
		scale: 1_000,
	},
} as const
