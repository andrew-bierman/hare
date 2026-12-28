// The Conversation group's fields (General tab, Advanced). Bounds and defaults mirror AgentDefinitionV1's loop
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
		hint: 'A reply that goes silent for 10–1800 seconds is cut off and retried.',
		min: 10_000,
		max: 1_800_000,
		step: 5_000,
		scale: 1_000,
	},
} as const

// The Compaction group's toggle (General tab, Advanced). Path and default mirror AgentDefinitionV1's session schema.
export const MEDIA_EVICTION_FIELD = {
	name: 'session.mediaEviction',
	label: 'Media eviction',
	hint: 'Aged media leaves the conversation and is kept as a workspace file. Off keeps it in the conversation.',
	defaultValue: true,
} as const
