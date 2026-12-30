// On-demand inspector dialog for an MCP server's live discovered tools, recently used tools, and connection diagnostics.
import type { McpServerStatus } from '@hare/definition'
import { CheckIcon, CopyIcon, SearchIcon, WrenchIcon, XIcon } from 'lucide-react'
import { memo, useCallback, useMemo, useState } from 'react'
import { LocalDateTime } from '@/components/local-time'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { filterMcpTools, inspectMcpServer, type McpServerDiagnostics } from '@/lib/mcp-inspector'
import { useCopyFeedback } from '@/lib/use-copy-feedback'

/** Presentational MCP tool & diagnostics inspector body, exported for direct SSR/unit testing. */
export const McpToolsInspectorView = memo(function McpToolsInspectorView({
	status,
	diagnostics,
	searchQuery,
	copiedTool,
	copiedAll = false,
	onSearchQueryChange,
	onCopyTool,
	onCopyAllTools,
}: {
	status: McpServerStatus
	diagnostics?: McpServerDiagnostics
	searchQuery: string
	copiedTool: string | null
	copiedAll?: boolean
	onSearchQueryChange: (next: string) => void
	onCopyTool: (toolName: string) => void
	onCopyAllTools?: (toolNames: readonly string[]) => void
}) {
	const diag = useMemo(() => diagnostics ?? inspectMcpServer(status), [diagnostics, status])
	const filteredTools = useMemo(
		() => filterMcpTools(diag.tools, searchQuery, diag.recentTools),
		[diag.tools, searchQuery, diag.recentTools],
	)

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-3" data-mcp-tools-inspector={status.name}>
			<div className="flex flex-wrap items-center gap-1.5 rounded-md border bg-muted/30 px-3 py-2 text-xs">
				<Badge variant={diag.isConnected ? 'secondary' : 'outline'} className="gap-1.5">
					<span
						className={
							diag.isConnected
								? 'size-1.5 rounded-full bg-emerald-500'
								: diag.needsAttention
									? 'size-1.5 rounded-full bg-amber-500'
									: 'size-1.5 rounded-full bg-sky-500'
						}
						aria-hidden="true"
					/>
					{diag.isConnected ? 'Connected' : status.state}
				</Badge>
				{diag.transportLabel && <Badge variant="outline">{diag.transportLabel}</Badge>}
				{diag.authLabel && <Badge variant="outline">{diag.authLabel}</Badge>}
				{diag.recentTools.size > 0 && (
					<Badge variant="secondary" className="tabular-nums">
						{diag.recentTools.size} recently used
					</Badge>
				)}
				{status.lastConnectedAt && (
					<span className="ml-auto text-muted-foreground">
						Connected <LocalDateTime value={status.lastConnectedAt} />
					</span>
				)}
			</div>

			{diag.tools.length > 3 && (
				<div className="flex items-center gap-2">
					<div className="relative flex-1">
						<SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
						<Input
							value={searchQuery}
							onChange={(e) => onSearchQueryChange(e.target.value)}
							placeholder="Filter tools by name…"
							className="h-8 pl-8 text-xs"
							aria-label={`Filter tools for ${status.name}`}
						/>
					</div>
					{searchQuery && (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							className="h-8 px-2 text-xs"
							onClick={() => onSearchQueryChange('')}
						>
							<XIcon className="mr-1 size-3.5" />
							Clear
						</Button>
					)}
					{onCopyAllTools && filteredTools.length > 1 && (
						<Button
							type="button"
							variant="outline"
							size="sm"
							className="h-8 shrink-0 px-2.5 text-xs"
							onClick={() => onCopyAllTools(filteredTools.map((t) => t.name))}
						>
							{copiedAll ? (
								<>
									<CheckIcon className="mr-1 size-3.5" />
									Copied
								</>
							) : (
								<>
									<CopyIcon className="mr-1 size-3.5" />
									Copy all ({filteredTools.length})
								</>
							)}
						</Button>
					)}
				</div>
			)}

			{diag.tools.length === 0 ? (
				<div className="flex items-center gap-2 rounded-md border border-dashed px-3 py-4 text-xs text-muted-foreground">
					<WrenchIcon className="size-4 shrink-0" />
					<span>
						{diag.toolCount && diag.toolCount > 0
							? `${diag.toolCount} tools reported by this server. Refresh tools to load individual tool names.`
							: 'No tools are currently advertised by this server.'}
					</span>
				</div>
			) : filteredTools.length === 0 ? (
				<div className="flex items-center justify-between gap-2 rounded-md border border-dashed px-3 py-4 text-xs text-muted-foreground">
					<span>No tools matching &ldquo;{searchQuery}&rdquo;.</span>
					<Button type="button" variant="outline" size="xs" onClick={() => onSearchQueryChange('')}>
						Clear filter
					</Button>
				</div>
			) : (
				<div className="min-h-0 flex-1 overflow-auto rounded-md border">
					<ul className="divide-y" aria-label={`Discovered tools for ${status.name}`}>
						{filteredTools.map((tool) => (
							<li
								key={tool.name}
								className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
							>
								<div className="flex min-w-0 items-center gap-2">
									<code className="truncate font-mono text-foreground" title={tool.name}>
										{tool.name}
									</code>
									{tool.recent && (
										<Badge variant="secondary" className="shrink-0 text-[10px]">
											Recent
										</Badge>
									)}
								</div>
								<Button
									type="button"
									variant="ghost"
									size="icon-xs"
									aria-label={`Copy tool name ${tool.name}`}
									onClick={() => onCopyTool(tool.name)}
								>
									{copiedTool === tool.name ? (
										<CheckIcon className="size-3" />
									) : (
										<CopyIcon className="size-3" />
									)}
								</Button>
							</li>
						))}
					</ul>
				</div>
			)}
		</div>
	)
})

const COPY_ALL_KEY = '__all__'

export const McpToolsInspectorDialog = memo(function McpToolsInspectorDialog({
	status,
	open,
	onOpenChange,
}: {
	status: McpServerStatus
	open: boolean
	onOpenChange: (open: boolean) => void
}) {
	const [searchQuery, setSearchQuery] = useState('')
	const { copied, copy } = useCopyFeedback<string>()
	const diag = useMemo(() => inspectMcpServer(status), [status])
	const handleCopyTool = useCallback(
		(toolName: string) =>
			void copy(toolName, {
				key: toolName,
				errorMessage: 'Could not copy tool name.',
			}),
		[copy],
	)
	const handleCopyAllTools = useCallback(
		(toolNames: readonly string[]) =>
			void copy(toolNames.join('\n'), {
				key: COPY_ALL_KEY,
				errorMessage: 'Could not copy tool names.',
			}),
		[copy],
	)

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="flex max-h-[80vh] flex-col sm:max-w-xl">
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2 text-base">
						<span className="font-mono">{status.name}</span>
						{diag.toolCount !== null && (
							<Badge variant="outline" className="text-xs font-normal tabular-nums">
								{diag.toolCount} {diag.toolCount === 1 ? 'tool' : 'tools'}
							</Badge>
						)}
					</DialogTitle>
					<DialogDescription className="truncate font-mono text-xs" title={status.url}>
						{status.url}
					</DialogDescription>
				</DialogHeader>
				<McpToolsInspectorView
					status={status}
					diagnostics={diag}
					searchQuery={searchQuery}
					copiedTool={copied === COPY_ALL_KEY ? null : copied}
					copiedAll={copied === COPY_ALL_KEY}
					onSearchQueryChange={setSearchQuery}
					onCopyTool={handleCopyTool}
					onCopyAllTools={handleCopyAllTools}
				/>
			</DialogContent>
		</Dialog>
	)
})
