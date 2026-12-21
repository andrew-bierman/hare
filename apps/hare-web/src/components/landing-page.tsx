import { TEMPLATES } from '@hare/templates'
import { Link } from '@tanstack/react-router'
import {
	AudioLinesIcon,
	BrainIcon,
	LayoutTemplateIcon,
	PlugIcon,
	ReceiptIcon,
	UsersIcon,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'
import { formatMicroUsd } from '@/lib/format'
import type { LandingData } from '@/lib/landing.server'

const FEATURES = [
	{
		title: 'Templates',
		description:
			'Start from opinionated templates with tools, instructions, and defaults wired up.',
		icon: LayoutTemplateIcon,
	},
	{
		title: 'Chat and voice',
		description: 'Talk to agents over streaming chat or real-time voice sessions.',
		icon: AudioLinesIcon,
	},
	{
		title: 'Tools and MCP',
		description: 'Connect remote MCP servers with OAuth and call their tools safely.',
		icon: PlugIcon,
	},
	{
		title: 'Memory and reminders',
		description: 'Persistent agent memory and scheduled reminders that carry across sessions.',
		icon: BrainIcon,
	},
	{
		title: 'Spend you can see',
		description: 'Per-turn cost shown right in chat, backed by daily caps per agent and per org.',
		icon: ReceiptIcon,
	},
	{
		title: 'Teams',
		description: 'Organizations, role-based access, and shareable invite links for your team.',
		icon: UsersIcon,
	},
] as const

export function LandingPage({ data }: { data: LandingData }) {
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
				<section className="flex flex-col items-start gap-6">
					<h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">Hare</h1>
					<p className="max-w-2xl text-lg text-muted-foreground sm:text-xl">
						Build and run AI agents on Cloudflare: chat, voice, tools, MCP, memory and reminders,
						with per-turn cost you can see.
					</p>
					<div className="flex flex-col items-start gap-3">
						<Button asChild size="lg">
							<Link to="/sign-in" search={{ error: undefined }}>
								{ctaLabel}
							</Link>
						</Button>
						{data.launched ? null : (
							<p className="text-sm text-muted-foreground">
								Hare is invite-only for invited users while billing is being built.
							</p>
						)}
					</div>
				</section>

				<section className="flex flex-col gap-6">
					<div className="flex flex-col gap-2">
						<h2 className="text-2xl font-semibold tracking-tight">What you get</h2>
						<p className="text-sm text-muted-foreground">
							Everything needed to build, run, and budget agents on Cloudflare.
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
						<Badge variant="secondary">Coming</Badge>
					</div>
				</section>

				<section className="flex flex-col gap-6">
					<div className="flex flex-col gap-2">
						<h2 className="text-2xl font-semibold tracking-tight">Templates</h2>
						<p className="text-sm text-muted-foreground">
							Real starting points loaded from the template registry.
						</p>
					</div>
					<div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
						{TEMPLATES.map((template) => (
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
				<Link
					to="/sign-in"
					search={{ error: undefined }}
					className="underline underline-offset-4 hover:text-foreground"
				>
					Sign in with GitHub
				</Link>
			</footer>
		</div>
	)
}

function PricingSection({ data }: { data: Extract<LandingData, { launched: true }> }) {
	const hasModels = data.chat.length > 0 || data.tts.length > 0 || data.stt.length > 0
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
								{[...data.stt, ...data.tts].map((model, index) => (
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
}
