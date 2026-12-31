import type { Page } from '@playwright/test'

export type OverflowKind =
	| 'doc-scroll'
	| 'past-viewport'
	| 'clipped-by-ancestor'
	| 'spills-parent'
	| 'unexpected-scroller'
	| 'clipped-text'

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
 * Only intentional scrollers (code blocks, markdown/data tables, KaTeX display math, mermaid diagrams, tab
 * strips)
 * and intentional accessible truncation (`text-overflow: ellipsis` / line-clamp with full text exposed)
 * are allowlisted.
 */
export function scanOverflow(page: Page): Promise<OverflowScanResult> {
	return page.evaluate(detectOverflow, {})
}

/**
 * The detector itself. It runs inside the page, so it stays self-contained: `page.evaluate` ships
 * only its source, and the component tests call it directly in a real browser.
 *
 * `strict` adds what a single component can be held to: text cut off by its own box, and fixed
 * dialogs that are taller than the viewport or scroll sideways.
 */
export function detectOverflow({ strict = false }: { strict?: boolean }): OverflowScanResult {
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
		if (el.closest('.sr-only, [data-sr-only], .katex-mathml, script, style, template, head'))
			return true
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
					// The shared tab strip scrolls sideways on narrow screens by design. The strip itself is
					// still held to the viewport; only the tabs scrolled inside it are excused.
					'[data-slot="tabs-list"]',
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
		// Wrapper directly holding a <table>, <pre> or artifact preview
		if (
			el.querySelector(
				':scope > table, :scope > pre, :scope > .shiki, :scope > [data-artifact-mode]',
			)
		)
			return true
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
		return Boolean(
			el.closest('[data-slot="scroll-area-viewport"], [data-radix-scroll-area-viewport]'),
		)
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

	const isInCollapsedSidebar = (el: Element): boolean => {
		const sidebar = el.closest('[data-slot="sidebar-container"], [data-slot="sidebar"]')
		if (!sidebar) return false
		return (
			sidebar.getAttribute('data-state') === 'collapsed' ||
			sidebar.closest('[data-state="collapsed"]') !== null
		)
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

	// Check every non-empty visible element (including display:inline)
	const all = Array.from(document.body.querySelectorAll('*'))
	for (const el of all) {
		if (issues.length >= MAX_ISSUES) break
		if (isHiddenOrDecorative(el)) continue
		const tag = el.tagName.toLowerCase()
		if (tag === 'html' || tag === 'body') continue
		if (hasPositionedOverlapExcuse(el)) continue
		// Streamdown's mermaid canvas pans and zooms (with fullscreen); only the box itself is checked.
		if (el.parentElement?.closest('[data-streamdown="mermaid"]')) continue

		const rect = el.getBoundingClientRect()
		if (rect.width < 1 || rect.height < 1) continue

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

		// Measure inline boxes with Range/getClientRects so multi-line or overflowing inline boxes are caught accurately
		const rects =
			style.display === 'inline'
				? Array.from(el.getClientRects()).filter((r) => r.width >= 1 && r.height >= 1)
				: [rect]
		const effectiveLeft = rects.length > 0 ? Math.min(...rects.map((r) => r.left)) : rect.left
		const effectiveRight = rects.length > 0 ? Math.max(...rects.map((r) => r.right)) : rect.right

		// (b) Elements extending past the viewport
		const clippedAncestor = findOverflowHiddenAncestor(el)
		const insideViewportScroller = isInsideScrollArea(el) && !clippedAncestor
		if (!insideViewportScroller && !isFloatingOverlay(el)) {
			const overRight = effectiveRight - vpWidth
			const overLeft = -effectiveLeft
			if (overRight > TOLERANCE || overLeft > TOLERANCE) {
				if (!hasAccessibleTruncation(el)) {
					if (!isInCollapsedSidebar(el)) {
						push({
							kind: 'past-viewport',
							selector: describe(el),
							text: snippet(el),
							detail: `rect=[${Math.round(effectiveLeft)}, ${Math.round(effectiveRight)}] viewport=[0, ${vpWidth}]${clippedAncestor ? ` (masked by ${describe(clippedAncestor)})` : ''}`,
						})
					}
				}
			}
		}

		// (c) Clipped by an overflow: hidden | clip ancestor OR spilling out of parent/message box
		if (clippedAncestor && !isFloatingOverlay(el)) {
			const cRect = clippedAncestor.getBoundingClientRect()
			const cStyle = getComputedStyle(clippedAncestor)
			const bLeft = Number.parseFloat(cStyle.borderLeftWidth) || 0
			const bRight = Number.parseFloat(cStyle.borderRightWidth) || 0
			const innerLeft = cRect.left + bLeft
			const innerRight = cRect.right - bRight
			if (
				cRect.width > 0 &&
				(effectiveRight > innerRight + TOLERANCE || effectiveLeft < innerLeft - TOLERANCE)
			) {
				// A switch thumb and a progress bar move inside their track; a separator bleeds to the edges.
				const isDecoration = el.matches(
					'[data-slot="switch-thumb"], [data-slot="progress-indicator"], [data-slot$="separator"]',
				)
				if (!isInCollapsedSidebar(el) && !isDecoration && !hasAccessibleTruncation(el)) {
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
							detail: `rect=[${Math.round(effectiveLeft)}, ${Math.round(effectiveRight)}] clippedBy=${describe(clippedAncestor)}[${Math.round(innerLeft)}, ${Math.round(innerRight)}] (overflowX=${cStyle.overflowX})`,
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
						(effectiveRight > pRect.right + TOLERANCE || effectiveLeft < pRect.left - TOLERANCE)
					) {
						const mLeft = Number.parseFloat(style.marginLeft) || 0
						const mRight = Number.parseFloat(style.marginRight) || 0
						const isIntentionalBleed =
							(mLeft < -0.5 || mRight < -0.5) &&
							effectiveLeft >= -TOLERANCE &&
							effectiveRight <= vpWidth + TOLERANCE
						const isSpinner = el.getAttribute('data-slot') === 'spinner'
						if (!isIntentionalBleed && !isSpinner && !hasAccessibleTruncation(el)) {
							push({
								kind: 'spills-parent',
								selector: describe(el),
								text: snippet(el),
								detail: `rect=[${Math.round(effectiveLeft)}, ${Math.round(effectiveRight)}] parent=${describe(parent)}[${Math.round(pRect.left)}, ${Math.round(pRect.right)}]`,
							})
						}
					}
				}
			}
		}
	}

	// (e) Text runs checked via Range.getClientRects() against nearest clipping ancestor, message box, and parent
	const range = document.createRange()
	const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
	let node: Node | null
	while ((node = walker.nextNode()) !== null && issues.length < MAX_ISSUES) {
		const text = node.textContent ?? ''
		if (!text.trim()) continue
		const el = node.parentElement
		if (!el) continue
		if (isHiddenOrDecorative(el)) continue
		if (isInsideAllowlistedScroller(el)) continue
		if (hasPositionedOverlapExcuse(el) || isFloatingOverlay(el)) continue
		if (hasAccessibleTruncation(el)) continue

		if (isInCollapsedSidebar(el)) continue

		// Ignore text inside elements that already have intentional scrolling
		let insideAnyScroller = false
		const clippedAncestor = findOverflowHiddenAncestor(el)
		for (let p: Element | null = el; p && p !== document.body; p = p.parentElement) {
			const po = getComputedStyle(p).overflowX
			if (po === 'auto' || po === 'scroll') {
				insideAnyScroller = true
				break
			}
		}
		if (insideAnyScroller) continue

		// Ignore text inside elements with accessible truncation on an ancestor
		let ancestorTruncated = false
		for (let p: Element | null = el; p && p !== document.body; p = p.parentElement) {
			if (hasAccessibleTruncation(p)) {
				ancestorTruncated = true
				break
			}
		}
		if (ancestorTruncated) continue

		// Find the nearest clipping boundary or message content box
		const messageBox = el.closest('[data-slot="message-content"], .is-assistant, .is-user')
		const own = strict ? getComputedStyle(el).overflowX : ''
		const selfClips = own === 'hidden' || own === 'clip'
		const boundary = selfClips ? el : (clippedAncestor ?? messageBox ?? el.parentElement)
		if (!boundary || boundary === document.body || boundary === document.documentElement) continue
		const bRect = boundary.getBoundingClientRect()
		if (bRect.width < 1) continue
		const bStyle = getComputedStyle(boundary)
		const bLeft = Number.parseFloat(bStyle.borderLeftWidth) || 0
		const bRight = Number.parseFloat(bStyle.borderRightWidth) || 0
		const innerLeft = bRect.left + bLeft
		const innerRight = bRect.right - bRight

		range.selectNodeContents(node)
		const clientRects = range.getClientRects()
		for (let i = 0; i < clientRects.length; i++) {
			const r = clientRects[i]
			if (r.width < 1 || r.height < 1) continue
			if (r.right > innerRight + TOLERANCE || r.left < innerLeft - TOLERANCE) {
				const trimmed = text.replace(/\s+/g, ' ').trim()
				push({
					kind: 'clipped-text',
					selector: describe(el),
					text: trimmed.length > 60 ? `${trimmed.slice(0, 57)}…` : trimmed,
					detail: `textRect=[${Math.round(r.left)}, ${Math.round(r.right)}] boundary=${describe(boundary)}[${Math.round(innerLeft)}, ${Math.round(innerRight)}] (overflowX=${bStyle.overflowX})`,
				})
				break
			}
		}
	}

	// (f) Fixed dialogs and sheets, which the loops above skip
	if (strict) {
		for (const el of all) {
			if (getComputedStyle(el).position !== 'fixed' || isHiddenOrDecorative(el)) continue
			if (el.matches('[data-slot$="-overlay"], [data-sonner-toaster]')) continue
			const rect = el.getBoundingClientRect()
			if (rect.height < 1) continue
			if (rect.top < -TOLERANCE || rect.bottom > vpHeight + TOLERANCE) {
				push({
					kind: 'past-viewport',
					selector: describe(el),
					text: snippet(el),
					detail: `rect.y=[${Math.round(rect.top)}, ${Math.round(rect.bottom)}] viewport.y=[0, ${vpHeight}]`,
				})
			}
			const { overflowX } = getComputedStyle(el)
			const scrolls = overflowX === 'auto' || overflowX === 'scroll'
			if (scrolls && el.scrollWidth > el.clientWidth + TOLERANCE) {
				push({
					kind: 'unexpected-scroller',
					selector: describe(el),
					text: snippet(el),
					detail: `scrollWidth=${el.scrollWidth} clientWidth=${el.clientWidth}`,
				})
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
				lines.push(
					`  - [${issue.kind}] ${issue.selector}: ${issue.detail}${issue.text ? ` | "${issue.text}"` : ''}`,
				)
			}
		}
	}
	lines.push('')
	lines.push(`TOTAL ISSUES: ${totalIssues} across ${entries.length} state(s)`)
	return lines.join('\n')
}
