import type { Page } from '@playwright/test'

export type OverflowKind =
	| 'doc-scroll'
	| 'past-viewport'
	| 'clipped-by-ancestor'
	| 'spills-parent'
	| 'unexpected-scroller'

export interface OverflowIssue {
	kind: OverflowKind
	selector: string
	text: string
	detail: string
}

export interface OverflowScanResult {
	viewport: { width: number; height: number }
	docScrollWidth: number
	docClientWidth: number
	issues: OverflowIssue[]
}

/**
 * Shared in-page overflow detector.
 *
 * Detects:
 *  (a) document horizontal scroll (`doc-scroll`)
 *  (b) elements whose rect extends past the viewport (`past-viewport`)
 *  (c) elements clipped by an `overflow: hidden | clip` ancestor or spilling out of their parent box
 *      (`clipped-by-ancestor`, `spills-parent`) — without letting `overflow-x: hidden` mask failures
 *  (d) unexpected horizontal scroll containers (`unexpected-scroller`)
 *
 * Only intentional scrollers (code blocks, markdown/data tables, KaTeX display math, mermaid diagrams)
 * and intentional accessible truncation (`text-overflow: ellipsis` / line-clamp with full text exposed)
 * are allowlisted.
 */
export async function scanOverflow(page: Page): Promise<OverflowScanResult> {
	return page.evaluate(() => {
		const TOLERANCE = 1.5
		const MAX_ISSUES = 40
		const vpWidth = window.innerWidth
		const vpHeight = window.innerHeight
		const docEl = document.documentElement
		const scrollEl = document.scrollingElement ?? docEl
		const docScrollWidth = Math.max(docEl.scrollWidth, scrollEl.scrollWidth)
		const docClientWidth = docEl.clientWidth

		const issues: OverflowIssue[] = []
		const seen = new Set<string>()

		const push = (issue: OverflowIssue) => {
			if (issues.length >= MAX_ISSUES) return
			const key = `${issue.kind}|${issue.selector}|${issue.detail}`
			if (seen.has(key)) return
			seen.add(key)
			issues.push(issue)
		}

		const describe = (el: Element): string => {
			const tag = el.tagName.toLowerCase()
			const id = el.id ? `#${el.id}` : ''
			const slot = el.getAttribute('data-slot')
			const slotPart = slot ? `[data-slot="${slot}"]` : ''
			const sd = el.getAttribute('data-streamdown')
			const sdPart = sd ? `[data-streamdown="${sd}"]` : ''
			const testId = el.getAttribute('data-testid')
			const testPart = testId ? `[data-testid="${testId}"]` : ''
			const cls =
				typeof el.className === 'string' && el.className.trim()
					? '.' +
						el.className
							.trim()
							.split(/\s+/)
							.slice(0, 3)
							.map((c) => c.slice(0, 28))
							.join('.')
					: ''
			return `${tag}${id}${slotPart}${sdPart}${testPart}${cls}`
		}

		const snippet = (el: Element): string => {
			const t = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
			return t.length > 60 ? `${t.slice(0, 57)}…` : t
		}

		const isHiddenOrDecorative = (el: Element): boolean => {
			if (el.closest('.sr-only, [data-sr-only], script, style, template, head')) return true
			// Ignore SVG internals (paths, circles, rects inside icons/charts)
			if (el.namespaceURI === 'http://www.w3.org/2000/svg' && el.tagName.toLowerCase() !== 'svg') {
				return true
			}
			const style = getComputedStyle(el)
			if (
				style.display === 'none' ||
				style.visibility === 'hidden' ||
				Number.parseFloat(style.opacity) === 0
			) {
				return true
			}
			// Ignore purely decorative aria-hidden elements (e.g. lucide icons, shimmer dots)
			if (el.getAttribute('aria-hidden') === 'true' && !el.querySelector('input, button, a')) {
				return true
			}
			return false
		}

		const isAllowlistedScroller = (el: Element): boolean => {
			if (el.tagName.toLowerCase() === 'pre') return true
			if (
				el.matches(
					[
						'[data-slot="table-container"]',
						'[data-slot="code-block"]',
						'[data-streamdown="code-block"]',
						'[data-streamdown="code-block-body"]',
						'[data-streamdown="table-wrapper"]',
						'[data-streamdown="mermaid-block"]',
						'[data-artifact-mode]',
						'.shiki',
						'.katex-display',
						'.mermaid',
					].join(', '),
				)
			) {
				return true
			}
			// Wrapper directly holding a <table> or <pre>
			if (el.querySelector(':scope > table, :scope > pre, :scope > .shiki')) return true
			return false
		}

		const isInsideAllowlistedScroller = (el: Element): boolean => {
			let cur: Element | null = el.parentElement
			while (cur && cur !== document.body) {
				const o = getComputedStyle(cur).overflowX
				if ((o === 'auto' || o === 'scroll') && isAllowlistedScroller(cur)) return true
				cur = cur.parentElement
			}
			return false
		}

		const isInsideScrollArea = (el: Element): boolean => {
			return Boolean(el.closest('[data-slot="scroll-area-viewport"], [data-radix-scroll-area-viewport]'))
		}

		const hasAccessibleTruncation = (el: Element): boolean => {
			const style = getComputedStyle(el)
			const truncates =
				(style.textOverflow === 'ellipsis' &&
					(style.overflowX === 'hidden' || style.overflowX === 'clip') &&
					style.whiteSpace === 'nowrap') ||
				(style.webkitLineClamp && style.webkitLineClamp !== 'none')
			if (!truncates) return false
			if (el.getAttribute('title') || el.getAttribute('aria-label')) return true
			const parent = el.parentElement
			if (parent && (parent.getAttribute('title') || parent.getAttribute('aria-label'))) return true
			return false
		}

		const isFloatingOverlay = (el: Element): boolean => {
			const style = getComputedStyle(el)
			return style.position === 'fixed' || style.position === 'absolute'
		}

		const hasPositionedOverlapExcuse = (el: Element): boolean => {
			const style = getComputedStyle(el)
			if (style.position === 'fixed') return true
			if (
				el.matches(
					'[data-slot="tooltip-content"], [data-slot="popover-content"], [data-slot="dropdown-menu-content"], [data-slot="hover-card-content"], [data-slot="dialog-overlay"], [data-slot="sheet-overlay"], [data-sonner-toaster]',
				)
			) {
				return true
			}
			return false
		}

		// (a) Document horizontal scroll
		if (docScrollWidth > docClientWidth + TOLERANCE || scrollEl.scrollWidth > vpWidth + TOLERANCE) {
			push({
				kind: 'doc-scroll',
				selector: 'document.documentElement',
				text: '',
				detail: `scrollWidth=${Math.round(docScrollWidth)} clientWidth=${Math.round(docClientWidth)} innerWidth=${vpWidth}`,
			})
		}

		// Find active clipping ancestors for every element (without letting them silence failures).
		const all = Array.from(document.body.querySelectorAll('*'))
		for (const el of all) {
			if (issues.length >= MAX_ISSUES) break
			if (isHiddenOrDecorative(el)) continue
			const tag = el.tagName.toLowerCase()
			if (tag === 'html' || tag === 'body') continue
			if (hasPositionedOverlapExcuse(el)) continue

			const rect = el.getBoundingClientRect()
			if (rect.width < 1 || rect.height < 1) continue

			// Skip elements far off-screen vertically? No, full-page layouts may have content below the fold;
			// we only care about horizontal overflow (x axis).
			const style = getComputedStyle(el)

			// (d) Unexpected horizontal scroll containers
			if (style.overflowX === 'auto' || style.overflowX === 'scroll') {
				if (el.scrollWidth > el.clientWidth + TOLERANCE) {
					if (!isAllowlistedScroller(el) && !isInsideAllowlistedScroller(el)) {
						push({
							kind: 'unexpected-scroller',
							selector: describe(el),
							text: snippet(el),
							detail: `scrollWidth=${Math.round(el.scrollWidth)} clientWidth=${Math.round(el.clientWidth)} overflowX=${style.overflowX}`,
						})
					}
				}
			}

			// Skip content intentionally scrolled inside an allowlisted scroller (table / code / math / mermaid)
			if (isInsideAllowlistedScroller(el)) continue

			// (b) Elements extending past the viewport
			const clippedAncestor = findOverflowHiddenAncestor(el)
			const insideViewportScroller = isInsideScrollArea(el) && !clippedAncestor
			if (!insideViewportScroller && !isFloatingOverlay(el)) {
				const overRight = rect.right - vpWidth
				const overLeft = -rect.left
				if (overRight > TOLERANCE || overLeft > TOLERANCE) {
					// If an element is truncated with accessible full value and only its *text* is wider, its rect won't exceed parent.
					// If its rect itself exceeds the viewport, that is a real bug even if an ancestor has overflow-x: hidden!
					if (!hasAccessibleTruncation(el)) {
						// Avoid noise from a visually-collapsed desktop sidebar rail shifting offscreen via transform
						const sidebar = el.closest('[data-slot="sidebar-container"], [data-slot="sidebar"]')
						const isCollapsedSidebar =
							sidebar?.getAttribute('data-state') === 'collapsed' ||
							sidebar?.closest('[data-state="collapsed"]') !== null
						if (!isCollapsedSidebar) {
							push({
								kind: 'past-viewport',
								selector: describe(el),
								text: snippet(el),
								detail: `rect=[${Math.round(rect.left)}, ${Math.round(rect.right)}] viewport=[0, ${vpWidth}]${clippedAncestor ? ` (masked by ${describe(clippedAncestor)})` : ''}`,
							})
						}
					}
				}
			}

			// (c) Clipped by an overflow: hidden | clip ancestor OR spilling out of parent box
			if (clippedAncestor && !isFloatingOverlay(el)) {
				const cRect = clippedAncestor.getBoundingClientRect()
				const cStyle = getComputedStyle(clippedAncestor)
				// Account for horizontal border width of the clipping ancestor
				const bLeft = Number.parseFloat(cStyle.borderLeftWidth) || 0
				const bRight = Number.parseFloat(cStyle.borderRightWidth) || 0
				const innerLeft = cRect.left + bLeft
				const innerRight = cRect.right - bRight
				if (
					cRect.width > 0 &&
					(rect.right > innerRight + TOLERANCE || rect.left < innerLeft - TOLERANCE)
				) {
					const sidebar = el.closest('[data-slot="sidebar-container"], [data-slot="sidebar"]')
					const isCollapsedSidebar =
						sidebar?.getAttribute('data-state') === 'collapsed' ||
						sidebar?.closest('[data-state="collapsed"]') !== null
					// Ignore decorative background/blur blobs or switch thumbs during transitions
					const isSwitchThumb = el.getAttribute('data-slot') === 'switch-thumb'
					if (!isCollapsedSidebar && !isSwitchThumb && !hasAccessibleTruncation(el)) {
						// If the element's parent is a scroll container, it's scrolled, not clipped.
						let insideAnyScroller = false
						for (let p = el.parentElement; p && p !== clippedAncestor; p = p.parentElement) {
							const po = getComputedStyle(p).overflowX
							if (po === 'auto' || po === 'scroll') {
								insideAnyScroller = true
								break
							}
						}
						if (!insideAnyScroller) {
							push({
								kind: 'clipped-by-ancestor',
								selector: describe(el),
								text: snippet(el),
								detail: `rect=[${Math.round(rect.left)}, ${Math.round(rect.right)}] clippedBy=${describe(clippedAncestor)}[${Math.round(innerLeft)}, ${Math.round(innerRight)}] (overflowX=${cStyle.overflowX})`,
							})
						}
					}
				}
			} else if (!isFloatingOverlay(el)) {
				const parent = el.parentElement
				if (parent && parent !== document.body && parent !== document.documentElement) {
					const pStyle = getComputedStyle(parent)
					if (pStyle.overflowX === 'visible') {
						const pRect = parent.getBoundingClientRect()
						if (
							pRect.width > 0 &&
							(rect.right > pRect.right + TOLERANCE || rect.left < pRect.left - TOLERANCE)
						) {
							// Allow intentional full-bleed negative horizontal margins (e.g. -mx-4 sticky bar / dialog footer)
							// as long as the element stays within its grandparent and viewport.
							const mLeft = Number.parseFloat(style.marginLeft) || 0
							const mRight = Number.parseFloat(style.marginRight) || 0
							const isIntentionalBleed =
								(mLeft < -0.5 || mRight < -0.5) &&
								rect.left >= -TOLERANCE &&
								rect.right <= vpWidth + TOLERANCE
							const isSpinner = el.getAttribute('data-slot') === 'spinner'
							// Ignore inline elements that wrap across lines, rotating spinners, or intentional full-bleed bars
							if (
								style.display !== 'inline' &&
								!isIntentionalBleed &&
								!isSpinner &&
								!hasAccessibleTruncation(el)
							) {
								push({
									kind: 'spills-parent',
									selector: describe(el),
									text: snippet(el),
									detail: `rect=[${Math.round(rect.left)}, ${Math.round(rect.right)}] parent=${describe(parent)}[${Math.round(pRect.left)}, ${Math.round(pRect.right)}]`,
								})
							}
						}
					}
				}
			}
		}

		function findOverflowHiddenAncestor(el: Element): Element | null {
			let cur = el.parentElement
			while (cur && cur !== document.body && cur !== document.documentElement) {
				const o = getComputedStyle(cur).overflowX
				if (o === 'hidden' || o === 'clip') return cur
				cur = cur.parentElement
			}
			return null
		}

		return {
			viewport: { width: vpWidth, height: vpHeight },
			docScrollWidth,
			docClientWidth,
			issues,
		}
	})
}

export function formatOverflowReport(
	entries: Array<{ label: string; result: OverflowScanResult }>,
): string {
	const lines: string[] = []
	let totalIssues = 0
	for (const { label, result } of entries) {
		totalIssues += result.issues.length
		if (result.issues.length === 0) {
			lines.push(`[OK] ${label} (${result.viewport.width}x${result.viewport.height})`)
		} else {
			lines.push(
				`[FAIL] ${label} (${result.viewport.width}x${result.viewport.height}) — ${result.issues.length} issue(s)`,
			)
			for (const issue of result.issues) {
				lines.push(`  - [${issue.kind}] ${issue.selector}: ${issue.detail}${issue.text ? ` | "${issue.text}"` : ''}`)
			}
		}
	}
	lines.push('')
	lines.push(`TOTAL ISSUES: ${totalIssues} across ${entries.length} state(s)`)
	return lines.join('\n')
}
