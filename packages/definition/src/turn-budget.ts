/** The outbound subrequest budget of one turn, as the `hare-agents` deployment is configured. */
export interface TurnSubrequestBudget {
	limit: number
	reserve: number
}

/** The sentence the settings screens show for the budget a turn actually gets. */
export function subrequestBudgetSummary(budget: TurnSubrequestBudget): string {
	return `Each turn may make up to ${budget.limit.toLocaleString('en-US')} outbound requests (tool, MCP and web calls), ${budget.reserve} of them kept for the reply. Set for the deployment with HARE_SUBREQUEST_LIMIT.`
}
