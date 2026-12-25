export { LIVE_CAPABILITIES, LockedOverrideError, liveCapabilities, resolve } from '@hare/definition'
export { ASSISTANT_INSTRUCTIONS, assistantTemplate } from './assistant/template'
export {
	GEMINI_DOCS_INSTRUCTIONS,
	GEMINI_DOCS_MCP_URL,
	geminiDocsTemplate,
} from './gemini-docs/template'
export { MCP_CONNECTOR_INSTRUCTIONS, mcpConnectorTemplate } from './mcp-connector/template'
export { NOTES_INSTRUCTIONS, notesTemplate } from './notes/template'
export { PLANNER_INSTRUCTIONS, plannerTemplate } from './planner/template'
export { getTemplate, offeredTemplates, TEMPLATES } from './registry'
export { SUPPORT_INSTRUCTIONS, supportTemplate } from './support/template'
export * from './types'
export { VOICE_ASSISTANT_INSTRUCTIONS, voiceAssistantTemplate } from './voice-assistant/template'
export { WEB_RESEARCHER_INSTRUCTIONS, webResearcherTemplate } from './web-researcher/template'
