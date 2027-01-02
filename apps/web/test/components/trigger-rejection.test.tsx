// Verifies Home shows the whole reason a webhook delivery was rejected on a phone, not only its first words.
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from '@tanstack/react-router'
import type { Activity } from '@hare/definition'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { page } from 'vitest/browser'
import { Triggers } from '@/components/activity-cards'
import { REJECTION_LABELS } from '@/lib/activity'

type Trigger = Activity['triggers'][number]

let root: Root | undefined

afterEach(() => {
	root?.unmount()
	document.body.replaceChildren()
})

/** Whether an ancestor that hides its overflow cuts off any line of `text`. */
function isClipped(text: Text) {
	const range = document.createRange()
	range.selectNodeContents(text)
	const lines = [...range.getClientRects()]
	for (let el = text.parentElement; el; el = el.parentElement) {
		if (getComputedStyle(el).overflowY === 'visible') continue
		const box = el.getBoundingClientRect()
		if (lines.some((line) => line.bottom > box.bottom + 1 || line.right > box.right + 1))
			return true
	}
	return lines.length === 0
}

function findText(label: string) {
	const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
	while (walker.nextNode()) {
		if (walker.currentNode.textContent?.includes(label)) return walker.currentNode as Text
	}
	throw new Error(`"${label}" is not on the page`)
}

test.each(Object.entries(REJECTION_LABELS))('shows all of %s at 390px', async (reason, label) => {
	await page.viewport(390, 844)
	const trigger: Trigger = {
		agentId: 'a',
		agentName: 'Guarded',
		kind: 'webhook',
		runs: 1,
		failed: 0,
		lastRunAt: Date.now(),
		enabled: false,
		lastDelivery: 'duplicate',
		lastRejectedAt: Date.now() - 3 * 86_400_000,
		lastRejectionReason: reason as Trigger['lastRejectionReason'],
	}
	const router = createRouter({
		routeTree: createRootRoute({
			component: () => (
				<div className="p-4">
					<Triggers triggers={[trigger]} />
				</div>
			),
		}),
		history: createMemoryHistory({ initialEntries: ['/'] }),
	})
	await router.load()
	root = createRoot(document.body.appendChild(document.createElement('div')))
	root.render(<RouterProvider router={router as never} />)
	await expect.element(page.getByText('3d ago')).toBeInTheDocument()
	await document.fonts.ready
	expect(isClipped(findText(label))).toBe(false)
})
