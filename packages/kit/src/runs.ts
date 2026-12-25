// What an agent run records about itself, shared by the D1 schema, the API contract and hare-agents.

/** What started a run. `sub_agent` is a run another agent asked for. */
export const RUN_TRIGGERS = ['chat', 'voice', 'api', 'schedule', 'webhook', 'sub_agent'] as const
export type RunTrigger = (typeof RUN_TRIGGERS)[number]

/** How a run stands. `interrupted` was cut off by an eviction or deploy; `aborted` was stopped by someone. */
export const RUN_STATUSES = ['running', 'completed', 'error', 'aborted', 'interrupted'] as const
export type RunStatus = (typeof RUN_STATUSES)[number]
