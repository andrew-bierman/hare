export { LIVE_CAPABILITIES, LockedOverrideError, liveCapabilities, resolve } from '@hare/definition'
export { APPROVAL_REPORT_INSTRUCTIONS, approvalReportTemplate } from './approval-report/template'
export { ASSISTANT_INSTRUCTIONS, assistantTemplate } from './assistant/template'
export { BROWSER_AGENT_INSTRUCTIONS, browserAgentTemplate } from './browser-agent/template'
export { CODER_INSTRUCTIONS, coderTemplate } from './coder/template'
export {
	GEMINI_DOCS_INSTRUCTIONS,
	GEMINI_DOCS_MCP_URL,
	geminiDocsTemplate,
} from './gemini-docs/template'
export { HARE_GUIDE_INSTRUCTIONS, hareGuideTemplate } from './hare-guide/template'
export { MCP_CONNECTOR_INSTRUCTIONS, mcpConnectorTemplate } from './mcp-connector/template'
export { NOTES_INSTRUCTIONS, notesTemplate } from './notes/template'
export { PLANNER_INSTRUCTIONS, plannerTemplate } from './planner/template'
export {
	agentTemplates,
	getTemplate,
	integrationTemplates,
	MAX_TEMPLATE_DESCRIPTION_LENGTH,
	type OfferedTemplatesOptions,
	offeredTemplates,
	TEMPLATES,
	type TemplateValidationResult,
	templateKindOf,
	validateTemplateRegistry,
	workerTemplates,
} from './registry'
export { SUPPORT_INSTRUCTIONS, supportTemplate } from './support/template'
export * from './types'
export { VOICE_ASSISTANT_INSTRUCTIONS, voiceAssistantTemplate } from './voice-assistant/template'
export { WEB_RESEARCHER_INSTRUCTIONS, webResearcherTemplate } from './web-researcher/template'
export { WORKER_INSTRUCTIONS, workerTemplate } from './worker/template'
