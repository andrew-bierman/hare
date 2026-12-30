import { agentTemplates } from '@hare/templates'
import { Link } from '@tanstack/react-router'
import {
	AudioLinesIcon,
	BrainIcon,
	CpuIcon,
	LayoutTemplateIcon,
	PlugIcon,
	ReceiptIcon,
	SlidersHorizontalIcon,
	UsersIcon,
	WorkflowIcon,
} from 'lucide-react'
import { memo, useMemo } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'
import { formatMicroUsd } from '@/lib/format'
import type { LandingData } from '@hare/core/schemas'

const FEATURES = [
	{
		title: 'Agents as config',
		description:
			'Instructions, model, tools, voice and approval rules live in one versioned definition.',
		icon: SlidersHorizontalIcon,
	},
	{
		title: 'Templates',
		description:
			'Start from an assistant, researcher, notes, planner, support, MCP or voice agent.',
		icon: LayoutTemplateIcon,
	},
	{
		title: 'Live model catalog',
		description: 'Models, reasoning effort and prices come straight from Cloudflare.',
		icon: CpuIcon,
	},
	{
		title: 'Chat and voice',
		description: 'Streaming chat and live voice calls on web, iPhone, iPad and Mac.',
		icon: AudioLinesIcon,
	},
	{
		title: 'Tools and MCP',
		description:
			'Built-in web search, fetch, reminders and history search, plus remote MCP servers with OAuth and per-tool approval.',
		icon: PlugIcon,
	},
	{
		title: 'Sub-agents and background runs',
		description:
			'Hand work to other agents in your org in the background, with progress streamed back.',
		icon: WorkflowIcon,
	},
	{
		title: 'Memory and reminders',
		description: 'Persistent agent memory and reminders that carry across sessions.',
		icon: BrainIcon,
	},
	{
		title: 'Spend you can see',
		description:
			'Per-turn cost shown in chat, daily caps per agent and per org, and an append-only ledger.',
		icon: ReceiptIcon,
	},
	{
		title: 'Teams',
		description: 'Organizations with Owner, Manager and Member roles, and invite links.',
		icon: UsersIcon,
	},
] as const

const OVERVIEW_ROWS = [
	{ label: 'Config', value: 'Versioned definitions' },
	{ label: 'Runtime', value: 'Cloudflare Durable Objects' },
	{ label: 'Models', value: 'Live catalog' },
	{ label: 'Tools', value: 'Built-in + remote MCP (OAuth)' },
	{ label: 'Billing', value: 'Per-turn cost and daily caps' },
	{ label: 'Roles', value: 'Owner, Manager, Member' },
] as const

const LANDING_TEMPLATES = agentTemplates()

export const LandingPage = memo(function LandingPage({ data }: { data: LandingData }) {
	const ctaLabel = data.launched ? 'Get started with GitHub' : 'Sign in'

	return (
		<div className="min-h-svh bg-background text-foreground">
			<header className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
				<Link to="/" className="text-lg font-semibold tracking-tight">
					Hare
				</Link>
				<Button asChild size="sm" variant={data.launched ? 'default' : 'outline'}>
					<Link to="/sign-in" search={{ error: undefined }}>
						{ctaLabel}
					</Link>
				</Button>
			</header>

			<Separator />

			<main className="mx-auto flex max-w-5xl flex-col gap-16 px-4 py-12 sm:px-6 sm:py-20">
				<section className="grid grid-cols-1 items-start gap-8 lg:grid-cols-12 lg:items-center">
					<div className="flex flex-col items-start gap-6 lg:col-span-7">
						<div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
							<span>iPhone, iPad and Mac</span>
							<Badge variant="secondary">In TestFlight beta</Badge>
						</div>
						<h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">Hare</h1>
						<p className="max-w-xl text-lg text-muted-foreground sm:text-xl">
							Build AI agents as config: models, tools, MCP, voice and sub-agents. Run them on
							Cloudflare with per-turn cost you can see.
						</p>
						<div className="flex flex-col items-start gap-3">
							<Button asChild size="lg">
								<Link to="/sign-in" search={{ error: undefined }}>
									{ctaLabel}
								</Link>
							</Button>
							{data.launched ? null : (
								<p className="text-sm text-muted-foreground">
									Hare is invite-only while billing is being built.
								</p>
							)}
						</div>
					</div>
					<Card className="lg:col-span-5">
						<CardHeader>
							<CardTitle>At a glance</CardTitle>
							<CardDescription>Idle agents cost nothing on Cloudflare Agents.</CardDescription>
						</CardHeader>
						<CardContent className="flex flex-col gap-3">
							{OVERVIEW_ROWS.map((row, index) => (
								<div key={row.label} className="flex flex-col gap-3">
									{index > 0 ? <Separator /> : null}
									<div className="flex items-center justify-between gap-4 text-sm">
										<span className="text-muted-foreground">{row.label}</span>
										<span className="text-right font-medium">{row.value}</span>
									</div>
								</div>
							))}
						</CardContent>
					</Card>
				</section>

				<section className="flex flex-col gap-6">
					<div className="flex flex-col gap-2">
						<h2 className="text-2xl font-semibold tracking-tight">What you get</h2>
						<p className="text-sm text-muted-foreground">
							Every setting shows the value that is actually used. Every turn shows what it cost.
						</p>
					</div>
					<div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
						{FEATURES.map((feature) => (
							<Card key={feature.title}>
								<CardHeader>
									<feature.icon className="size-5 text-muted-foreground" />
									<CardTitle>{feature.title}</CardTitle>
									<CardDescription>{feature.description}</CardDescription>
								</CardHeader>
							</Card>
						))}
					</div>
					<div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
						<span>Native apps for iPhone, iPad and Mac</span>
						<Badge variant="secondary">In TestFlight beta</Badge>
					</div>
				</section>

				<section className="flex flex-col gap-6">
					<div className="flex flex-col gap-2">
						<h2 className="text-2xl font-semibold tracking-tight">Templates</h2>
						<p className="text-sm text-muted-foreground">
							Pick a starting point and adjust the settings later.
						</p>
					</div>
					<div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
						{LANDING_TEMPLATES.map((template) => (
							<Card key={template.id}>
								<CardHeader>
									<div className="flex flex-wrap items-center justify-between gap-2">
										<CardTitle>{template.title}</CardTitle>
										<Badge variant="outline">{template.category}</Badge>
									</div>
									<CardDescription>{template.description}</CardDescription>
								</CardHeader>
							</Card>
						))}
					</div>
				</section>

				{data.launched ? <PricingSection data={data} /> : null}
			</main>

			<Separator />

			<footer className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-4 py-6 text-sm text-muted-foreground sm:px-6">
				<span>Built on Cloudflare Agents</span>
				<nav aria-label="Footer" className="flex flex-wrap items-center gap-4">
					<Link
						to="/sign-in"
						search={{ error: undefined }}
						className="underline underline-offset-4 hover:text-foreground"
					>
						Sign in with GitHub
					</Link>
					<Link to="/privacy" className="underline underline-offset-4 hover:text-foreground">
						Privacy
					</Link>
					<Link to="/support" className="underline underline-offset-4 hover:text-foreground">
						Support
					</Link>
				</nav>
			</footer>
		</div>
	)
})

const PricingSection = memo(function PricingSection({
	data,
}: {
	data: Extract<LandingData, { launched: true }>
}) {
	const hasModels = data.chat.length > 0 || data.tts.length > 0 || data.stt.length > 0
	const voiceModels = useMemo(() => [...data.stt, ...data.tts], [data.stt, data.tts])
	const markupPercent = ((data.markupBps - 10_000) / 100).toLocaleString('en-US', {
		maximumFractionDigits: 2,
	})

	return (
		<section id="pricing" className="flex flex-col gap-6">
			<div className="flex flex-col gap-2">
				<h2 className="text-2xl font-semibold tracking-tight">Pricing</h2>
				<p className="max-w-2xl text-sm text-muted-foreground">
					Prepaid credits, pay per use, no subscription. Spend caps per agent and per org, with
					per-turn cost shown in chat. Prices below are what you pay (live catalog ×{' '}
					{data.markupBps / 10_000}, a {markupPercent}% markup). Credits: coming at launch.
				</p>
			</div>

			{!hasModels ? (
				<Card>
					<CardContent className="pt-6 text-sm text-muted-foreground">
						No models are currently in the live catalog.
					</CardContent>
				</Card>
			) : (
				<div className="flex flex-col gap-4">
					{data.chat.length > 0 ? (
						<Card>
							<CardHeader>
								<CardTitle>Chat models</CardTitle>
								<CardDescription>Per 1M tokens</CardDescription>
							</CardHeader>
							<CardContent className="flex flex-col gap-3">
								{data.chat.map((model, index) => (
									<div key={model.id} className="flex flex-col gap-3">
										{index > 0 ? <Separator /> : null}
										<div className="flex flex-col justify-between gap-1 sm:flex-row sm:items-center">
											<div className="min-w-0">
												<div className="font-medium">{model.label}</div>
												<div className="break-all text-xs text-muted-foreground">{model.id}</div>
											</div>
											<div className="text-sm text-muted-foreground sm:text-right">
												{formatMicroUsd(model.price.input)} in
												{model.price.cachedInput !== undefined
													? ` · ${formatMicroUsd(model.price.cachedInput)} cached`
													: ''}{' '}
												· {formatMicroUsd(model.price.output)} out / 1M tokens
											</div>
										</div>
									</div>
								))}
							</CardContent>
						</Card>
					) : null}

					{data.tts.length > 0 || data.stt.length > 0 ? (
						<Card>
							<CardHeader>
								<CardTitle>Voice models</CardTitle>
								<CardDescription>Billed per unit reported by the catalog</CardDescription>
							</CardHeader>
							<CardContent className="flex flex-col gap-3">
								{voiceModels.map((model, index) => (
									<div key={model.id} className="flex flex-col gap-3">
										{index > 0 ? <Separator /> : null}
										<div className="flex flex-col justify-between gap-1 sm:flex-row sm:items-center">
											<div className="min-w-0">
												<div className="flex flex-wrap items-center gap-2">
													<span className="font-medium">{model.label}</span>
													<Badge variant="outline">{model.kind.toUpperCase()}</Badge>
												</div>
												<div className="break-all text-xs text-muted-foreground">{model.id}</div>
											</div>
											<div className="text-sm text-muted-foreground sm:text-right">
												{Object.entries(model.price)
													.map(([unit, amount]) => `${formatMicroUsd(amount)} ${unit}`)
													.join(' · ')}
											</div>
										</div>
									</div>
								))}
							</CardContent>
						</Card>
					) : null}
				</div>
			)}
		</section>
	)
})
