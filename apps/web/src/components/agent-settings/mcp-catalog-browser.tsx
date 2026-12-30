import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpenIcon, ExternalLinkIcon, SearchIcon, XIcon } from 'lucide-react'
import { memo, useCallback, useEffect, useId, useMemo, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldTitle,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
	Item,
	ItemActions,
	ItemContent,
	ItemDescription,
	ItemGroup,
	ItemTitle,
} from '@/components/ui/item'
import { Spinner } from '@/components/ui/spinner'
import { type McpCatalogEntry, mcpCatalogQuery } from '@/lib/mcp-catalog'
import {
	countMcpCatalogFacets,
	DEFAULT_MCP_CATALOG_FILTER,
	filterMcpCatalogEntries,
	type McpCatalogFilter,
	safeExternalHttpUrl,
} from '@/lib/mcp-management'
import { MCP_TRANSPORT_LABELS } from '@/lib/mcp-section'

const EMPTY_CATALOG_ENTRIES: readonly McpCatalogEntry[] = []

/** Presentational MCP catalog browser, exported so its markup can be tested without a query client. */
export const McpCatalogBrowserView = memo(function McpCatalogBrowserView({
	open,
	query,
	entries,
	configuredUrls,
	filter = DEFAULT_MCP_CATALOG_FILTER,
	loading = false,
	degraded = false,
	error = null,
	disabled = false,
	onToggleOpen,
	onPreload,
	onQueryChange,
	onFilterChange,
	onAdd,
}: {
	open: boolean
	query: string
	entries: readonly McpCatalogEntry[]
	configuredUrls: ReadonlySet<string>
	filter?: McpCatalogFilter
	loading?: boolean
	degraded?: boolean
	error?: string | null
	disabled?: boolean
	onToggleOpen: () => void
	onPreload?: () => void
	onQueryChange: (next: string) => void
	onFilterChange?: (next: McpCatalogFilter) => void
	onAdd: (entry: McpCatalogEntry) => void
}) {
	const id = useId()
	const facets = useMemo(() => countMcpCatalogFacets(entries), [entries])
	const visibleEntries = useMemo(() => filterMcpCatalogEntries(entries, filter), [entries, filter])
	const hasActiveFacet =
		filter.source !== 'all' || filter.auth !== 'all' || filter.transport !== 'all'

	const updateFilter = (patch: Partial<McpCatalogFilter>) => {
		onFilterChange?.({ ...filter, ...patch })
	}

	return (
		<FieldGroup className="gap-3 rounded-lg border border-border/70 bg-muted/20 p-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-col gap-0.5">
					<FieldTitle>Browse MCP catalog</FieldTitle>
					<FieldDescription>
						Free, direct remote MCP servers from the Official MCP Registry and curated defaults.
					</FieldDescription>
				</div>
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={disabled}
					onMouseEnter={onPreload}
					onFocus={onPreload}
					onClick={onToggleOpen}
				>
					<BookOpenIcon />
					{open ? 'Hide catalog' : 'Browse catalog'}
				</Button>
			</div>

			{open && (
				<div className="flex flex-col gap-3">
					<Field>
						<FieldLabel htmlFor={`${id}-catalog-search`} className="sr-only">
							Search MCP catalog
						</FieldLabel>
						<div className="flex min-w-0 items-center gap-2">
							<div className="relative min-w-0 flex-1">
								<SearchIcon className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
								<Input
									id={`${id}-catalog-search`}
									value={query}
									placeholder="Search Official MCP Registry & curated servers..."
									className="pl-8"
									disabled={disabled}
									onChange={(e) => onQueryChange(e.target.value)}
								/>
							</div>
							{query && (
								<Button
									type="button"
									variant="ghost"
									size="sm"
									disabled={disabled}
									onClick={() => onQueryChange('')}
								>
									<XIcon className="mr-1 size-3.5" />
									Clear
								</Button>
							)}
						</div>
					</Field>

					{!loading && !error && entries.length > 0 && (
						<div className="flex flex-wrap items-center justify-between gap-2">
							<div
								className="flex flex-wrap items-center gap-1.5"
								role="group"
								aria-label="Filter MCP catalog"
							>
								<Button
									type="button"
									size="xs"
									variant={filter.source === 'all' ? 'secondary' : 'outline'}
									aria-pressed={filter.source === 'all'}
									disabled={disabled}
									onClick={() => updateFilter({ source: 'all' })}
								>
									All ({facets.total})
								</Button>
								<Button
									type="button"
									size="xs"
									variant={filter.source === 'curated' ? 'secondary' : 'outline'}
									aria-pressed={filter.source === 'curated'}
									disabled={disabled || facets.curated === 0}
									onClick={() => updateFilter({ source: 'curated' })}
								>
									Curated ({facets.curated})
								</Button>
								<Button
									type="button"
									size="xs"
									variant={filter.source === 'registry' ? 'secondary' : 'outline'}
									aria-pressed={filter.source === 'registry'}
									disabled={disabled || facets.registry === 0}
									onClick={() => updateFilter({ source: 'registry' })}
								>
									Registry ({facets.registry})
								</Button>
								<Button
									type="button"
									size="xs"
									variant={filter.auth === 'no-auth' ? 'secondary' : 'outline'}
									aria-pressed={filter.auth === 'no-auth'}
									disabled={disabled || facets.noAuth === 0}
									onClick={() =>
										updateFilter({ auth: filter.auth === 'no-auth' ? 'all' : 'no-auth' })
									}
								>
									No sign-in ({facets.noAuth})
								</Button>
								{facets.requiresAuth > 0 && (
									<Button
										type="button"
										size="xs"
										variant={filter.auth === 'requires-auth' ? 'secondary' : 'outline'}
										aria-pressed={filter.auth === 'requires-auth'}
										disabled={disabled}
										onClick={() =>
											updateFilter({
												auth: filter.auth === 'requires-auth' ? 'all' : 'requires-auth',
											})
										}
									>
										Sign-in required ({facets.requiresAuth})
									</Button>
								)}
							</div>
							<span className="text-xs text-muted-foreground tabular-nums">
								Showing {visibleEntries.length} of {entries.length}
							</span>
						</div>
					)}

					{degraded && (
						<p className="text-xs text-muted-foreground">
							Official MCP Registry is currently unreachable; showing curated servers.
						</p>
					)}

					{error ? (
						<FieldError>{error}</FieldError>
					) : loading ? (
						<div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
							<Spinner />
							<span>Loading catalog…</span>
						</div>
					) : entries.length === 0 ? (
						<p className="py-2 text-sm text-muted-foreground">
							No matching remote MCP servers found.
						</p>
					) : visibleEntries.length === 0 ? (
						<div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed px-3 py-3 text-xs text-muted-foreground">
							<span>No servers match the selected catalog filters.</span>
							{hasActiveFacet && (
								<Button
									type="button"
									variant="outline"
									size="xs"
									onClick={() => onFilterChange?.(DEFAULT_MCP_CATALOG_FILTER)}
								>
									Reset filters
								</Button>
							)}
						</div>
					) : (
						<ItemGroup className="max-h-80 gap-2 overflow-y-auto pr-1">
							{visibleEntries.map((entry) => {
								const alreadyAdded = configuredUrls.has(entry.url)
								const docsUrl = safeExternalHttpUrl(entry.websiteUrl)
								const repoUrl = safeExternalHttpUrl(entry.repositoryUrl)
								return (
									<Item key={`${entry.source}:${entry.id}`} variant="outline" size="sm">
										<ItemContent className="min-w-0">
											<ItemTitle className="flex flex-wrap items-center gap-1.5">
												<span>{entry.title}</span>
												<Badge variant={entry.source === 'curated' ? 'secondary' : 'outline'}>
													{entry.source === 'curated' ? 'Curated' : 'Registry'}
												</Badge>
												{entry.requiresAuth && <Badge variant="outline">Sign-in required</Badge>}
												<Badge variant="outline">{MCP_TRANSPORT_LABELS[entry.transport]}</Badge>
											</ItemTitle>
											{entry.description && (
												<ItemDescription className="line-clamp-2">
													{entry.description}
												</ItemDescription>
											)}
											<ItemDescription className="truncate font-mono text-xs">
												{entry.url}
											</ItemDescription>
											{entry.headers.length > 0 && (
												<ItemDescription className="text-xs">
													Headers: {entry.headers.map((h) => h.name).join(', ')}
												</ItemDescription>
											)}
											{(docsUrl || repoUrl) && (
												<div className="flex flex-wrap items-center gap-3 pt-0.5 text-xs">
													{docsUrl && (
														<a
															href={docsUrl}
															target="_blank"
															rel="noopener noreferrer"
															className="inline-flex items-center gap-1 text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
														>
															Docs
															<ExternalLinkIcon className="size-3" />
														</a>
													)}
													{repoUrl && (
														<a
															href={repoUrl}
															target="_blank"
															rel="noopener noreferrer"
															className="inline-flex items-center gap-1 text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
														>
															Repository
															<ExternalLinkIcon className="size-3" />
														</a>
													)}
												</div>
											)}
										</ItemContent>
										<ItemActions>
											<Button
												type="button"
												variant="outline"
												size="sm"
												disabled={disabled || alreadyAdded}
												onClick={() => onAdd(entry)}
											>
												{alreadyAdded ? 'Added' : 'Add'}
											</Button>
										</ItemActions>
									</Item>
								)
							})}
						</ItemGroup>
					)}
				</div>
			)}
		</FieldGroup>
	)
})

export const McpCatalogBrowser = memo(function McpCatalogBrowser({
	servers,
	disabled,
	onAddFromCatalog,
}: {
	servers: ReadonlyArray<{ url: string }>
	disabled: boolean
	onAddFromCatalog: (entry: McpCatalogEntry) => void
}) {
	const queryClient = useQueryClient()
	const [open, setOpen] = useState(false)
	const [query, setQuery] = useState('')
	const [debouncedQuery, setDebouncedQuery] = useState('')
	const [filter, setFilter] = useState<McpCatalogFilter>(DEFAULT_MCP_CATALOG_FILTER)

	useEffect(() => {
		const timer = setTimeout(() => setDebouncedQuery(query), 250)
		return () => clearTimeout(timer)
	}, [query])

	const catalog = useQuery({
		...mcpCatalogQuery(debouncedQuery),
		enabled: open,
	})
	const configuredUrls = useMemo(() => new Set(servers.map((s) => s.url)), [servers])
	const toggleOpen = useCallback(() => setOpen((prev) => !prev), [])
	const preloadCatalog = useCallback(() => {
		if (!open) void queryClient.prefetchQuery(mcpCatalogQuery(''))
	}, [open, queryClient])

	return (
		<McpCatalogBrowserView
			open={open}
			query={query}
			entries={catalog.data?.entries ?? EMPTY_CATALOG_ENTRIES}
			configuredUrls={configuredUrls}
			filter={filter}
			loading={open && catalog.isPending}
			degraded={catalog.data?.degraded ?? false}
			error={catalog.isError ? catalog.error.message : null}
			disabled={disabled}
			onToggleOpen={toggleOpen}
			onPreload={preloadCatalog}
			onQueryChange={setQuery}
			onFilterChange={setFilter}
			onAdd={onAddFromCatalog}
		/>
	)
})
