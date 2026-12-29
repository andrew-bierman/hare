import { useQuery } from '@tanstack/react-query'
import { BookOpenIcon, SearchIcon } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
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
import { MCP_TRANSPORT_LABELS } from '@/lib/mcp-section'

/** Presentational MCP catalog browser, exported so its markup can be tested without a query client. */
export function McpCatalogBrowserView({
	open,
	query,
	entries,
	configuredUrls,
	loading = false,
	degraded = false,
	error = null,
	disabled = false,
	onToggleOpen,
	onQueryChange,
	onAdd,
}: {
	open: boolean
	query: string
	entries: readonly McpCatalogEntry[]
	configuredUrls: ReadonlySet<string>
	loading?: boolean
	degraded?: boolean
	error?: string | null
	disabled?: boolean
	onToggleOpen: () => void
	onQueryChange: (next: string) => void
	onAdd: (entry: McpCatalogEntry) => void
}) {
	const id = useId()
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
						<div className="relative">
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
					</Field>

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
					) : (
						<ItemGroup className="max-h-80 gap-2 overflow-y-auto pr-1">
							{entries.map((entry) => {
								const alreadyAdded = configuredUrls.has(entry.url)
								return (
									<Item key={`${entry.source}:${entry.id}`} variant="outline" size="sm">
										<ItemContent className="min-w-0">
											<ItemTitle className="flex flex-wrap items-center gap-1.5">
												<span>{entry.title}</span>
												<Badge variant={entry.source === 'curated' ? 'secondary' : 'outline'}>
													{entry.source === 'curated' ? 'Curated' : 'Community'}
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
}

export function McpCatalogBrowser({
	servers,
	disabled,
	onAddFromCatalog,
}: {
	servers: ReadonlyArray<{ url: string }>
	disabled: boolean
	onAddFromCatalog: (entry: McpCatalogEntry) => void
}) {
	const [open, setOpen] = useState(false)
	const [query, setQuery] = useState('')
	const [debouncedQuery, setDebouncedQuery] = useState('')

	useEffect(() => {
		const timer = setTimeout(() => setDebouncedQuery(query), 250)
		return () => clearTimeout(timer)
	}, [query])

	const catalog = useQuery({
		...mcpCatalogQuery(debouncedQuery),
		enabled: open,
	})
	const configuredUrls = new Set(servers.map((s) => s.url))

	return (
		<McpCatalogBrowserView
			open={open}
			query={query}
			entries={catalog.data?.entries ?? []}
			configuredUrls={configuredUrls}
			loading={open && catalog.isPending}
			degraded={catalog.data?.degraded ?? false}
			error={catalog.isError ? catalog.error.message : null}
			disabled={disabled}
			onToggleOpen={() => setOpen((prev) => !prev)}
			onQueryChange={setQuery}
			onAdd={onAddFromCatalog}
		/>
	)
}
