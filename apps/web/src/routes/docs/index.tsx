import { PublicPageFooter, PublicPageHeader } from '@hare/app'
import { config } from '@hare/config'
import { Badge } from '@hare/ui/components/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@hare/ui/components/card'
import { createFileRoute, Link } from '@tanstack/react-router'
import { ArrowRight, Book, Bot, Code, ExternalLink, GitBranch } from 'lucide-react'

// Local references for cleaner code
const APP_CONFIG = config.app

export const Route = createFileRoute('/docs/')({
	component: DocsPage,
	head: () => ({
		title: 'Documentation - Hare',
		meta: [{ name: 'description', content: 'Learn how to build and deploy AI agents with Hare' }],
	}),
})

const DOCS_SECTIONS = [
	{
		title: 'API Reference',
		description: 'REST API & MCP documentation',
		icon: Book,
		href: '/docs/api',
		links: [
			{ label: 'API Guide', href: '/docs/api' },
			{ label: 'OpenAPI Reference', href: '/api/docs' },
		],
	},
]

function DocsPage() {
	return (
		<div className="flex min-h-screen flex-col">
			<PublicPageHeader Link={Link} />

			{/* Hero */}
			<section className="px-4 py-12 sm:py-16 border-b bg-muted/30">
				<div className="container max-w-4xl mx-auto text-center">
					<Badge
						variant="secondary"
						className="mb-4 bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400"
					>
						<Book className="h-3 w-3 mr-1" />
						Documentation
					</Badge>
					<h1 className="text-3xl font-bold tracking-tight sm:text-4xl md:text-5xl">
						Build AI Agents with{' '}
						<span className="bg-gradient-to-r from-orange-500 to-amber-500 bg-clip-text text-transparent">
							Hare
						</span>
					</h1>
					<p className="mt-4 text-muted-foreground text-lg max-w-2xl mx-auto">
						Learn how to create, deploy, and manage AI agents on Cloudflare's edge network.
					</p>
				</div>
			</section>

			{/* Documentation Sections */}
			<section className="px-4 py-12 sm:py-16">
				<div className="container max-w-6xl mx-auto">
					<div className="grid gap-6 sm:grid-cols-2">
						{DOCS_SECTIONS.map((section) => (
							<Card key={section.title} className="h-full">
								<CardHeader>
									<div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10 mb-2">
										<section.icon className="h-5 w-5 text-primary" />
									</div>
									<CardTitle>{section.title}</CardTitle>
									<CardDescription>{section.description}</CardDescription>
								</CardHeader>
								<CardContent>
									<ul className="space-y-2">
										{section.links.map((link) => (
											<li key={link.label}>
												<Link
													to={link.href}
													className="text-sm text-muted-foreground hover:text-primary flex items-center gap-1"
												>
													<ArrowRight className="h-3 w-3" />
													{link.label}
												</Link>
											</li>
										))}
									</ul>
								</CardContent>
							</Card>
						))}
					</div>
				</div>
			</section>

			{/* Resources */}
			<section className="px-4 py-12 sm:py-16">
				<div className="container max-w-4xl mx-auto">
					<div className="text-center mb-8">
						<h2 className="text-2xl font-bold">Additional Resources</h2>
					</div>

					<div className="grid gap-4 sm:grid-cols-3">
						<a
							href={APP_CONFIG.repository}
							target="_blank"
							rel="noopener noreferrer"
							className="flex items-center gap-3 p-4 rounded-lg border hover:border-primary transition-colors"
						>
							<GitBranch className="h-5 w-5 text-muted-foreground" />
							<div>
								<div className="font-medium">GitHub</div>
								<div className="text-sm text-muted-foreground">View source code</div>
							</div>
							<ExternalLink className="h-4 w-4 ml-auto text-muted-foreground" />
						</a>

						<Link
							to="/dashboard"
							className="flex items-center gap-3 p-4 rounded-lg border hover:border-primary transition-colors"
						>
							<Bot className="h-5 w-5 text-muted-foreground" />
							<div>
								<div className="font-medium">Dashboard</div>
								<div className="text-sm text-muted-foreground">Manage agents</div>
							</div>
							<ArrowRight className="h-4 w-4 ml-auto text-muted-foreground" />
						</Link>

						<a
							href="/api/docs"
							className="flex items-center gap-3 p-4 rounded-lg border hover:border-primary transition-colors"
						>
							<Code className="h-5 w-5 text-muted-foreground" />
							<div>
								<div className="font-medium">API Docs</div>
								<div className="text-sm text-muted-foreground">OpenAPI reference</div>
							</div>
							<ExternalLink className="h-4 w-4 ml-auto text-muted-foreground" />
						</a>
					</div>
				</div>
			</section>

			<PublicPageFooter Link={Link} />
		</div>
	)
}
