// Content that real members and real integrations produce, at its least convenient.
const TOKEN = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'

export const LONG_WORD = 'Supercalifragilisticexpialidocious'.repeat(5)
export const LONG_ID = `org_1234567890abcdef_agent_0987654321fedcba_exec_${TOKEN}${TOKEN}`
export const LONG_URL = `https://subdomain.very-long-hostname-for-overflow-testing.internal/api/v1/organizations/${LONG_ID}/artifacts?token=${TOKEN}`
export const LONG_NAME =
	'EnterpriseProductionMultiRegionAnalyticsOrchestrationAssistantAlphaBetaGamma'
export const SPACED_NAME =
	'Enterprise production multi region analytics orchestration assistant for quarterly finance'
export const LONG_FILENAME = `Q4_2026_consolidated_financial_audit_and_infrastructure_telemetry_report_final_v12_${'segment'.repeat(4)}.txt`
export const LONG_TOOL =
	'mcp_enterprise_analytics_server__execute_deeply_nested_diagnostic_query_with_extended_metadata'
export const LONG_MODEL =
	'@example/provider/ultra-long-model-identifier-128e-instruct-fp8-experimental-preview-v2'
export const LONG_EMAIL =
	'firstname.middlename.lastname+hare-notifications@a-very-long-company-domain-name.example.com'
export const LONG_CODE = `const result = await fetch("${LONG_URL}", { headers: { Authorization: "Bearer ${'x'.repeat(80)}" } })`
export const LONG_SENTENCE = `${SPACED_NAME} ${LONG_URL} `.repeat(3).trim()
export const ISO_DATE = '2026-12-30T12:34:56.000Z'

/** `count` items built from their index, for lists long enough to need scrolling. */
export function many<T>(count: number, make: (index: number) => T): T[] {
	return Array.from({ length: count }, (_, index) => make(index))
}
