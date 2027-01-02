import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkAppleUiHygiene, scanSwiftSource } from './check-apple-ui-hygiene'

const SCRATCH = path.resolve(import.meta.dirname, '..', '.cache-hygiene-test')

describe('check-apple-ui-hygiene', () => {
	it('detects Color(red:), fixed text frame widths, and force-unwrapped layout constants', () => {
		const source = `
			import SwiftUI
			struct Demo: View {
				var body: some View {
					Text("Hello")
						.frame(width: 120)
						.foregroundStyle(Color(red: 0.1, green: 0.2, blue: 0.3))
						.padding(CGFloat(8)!)
						.task { try? await Task.sleep(for: .seconds(1)) }
					Button("Save", systemImage: "checkmark") {}
				}
			}
		`
		expect(scanSwiftSource(source)).toEqual({
			colorLiteral: 1,
			fixedTextWidth: 1,
			forceUnwrapLayout: 1,
			fixedTaskSleep: 1,
			redundantCheckmarkButton: 1,
		})
	})

	it('counts hand-made backgrounds, borders, shadows and glass, and allows the system background', () => {
		const source = `
			Text("Card")
				.background(.fill.tertiary, in: .rect(cornerRadius: 8))
				.overlay(Capsule().strokeBorder(.red))
				.shadow(radius: 4)
				.glassEffect(.regular)
				.foregroundStyle(Color(hex: 0xff0000))
				.background { RoundedRectangle(cornerRadius: 8).fill(.red) }
				.overlay(Capsule().stroke(.red))
				.border(.red)
				.background(.bar)
				.background(.background, in: .rect(cornerRadius: 8))
			Text("Plain")
				.listRowBackground(Color.clear)
				.background(.background)
				.background(.background, ignoresSafeAreaEdges: .all)
		`
		expect(scanSwiftSource(source)).toEqual({ handMadeSurface: 10 })
	})

	it('detects a section wrapped as one row', () => {
		const view = (conformance: string) => `
			private struct Overview: ${conformance} {
				let total: Int
				var body: some View {
					Section("Overview") { Text("\\(total)") }
				}
			}
		`
		expect(scanSwiftSource(view('View, Equatable'))).toEqual({ collapsedSection: 1 })
		expect(scanSwiftSource(view('Equatable, View'))).toEqual({ collapsedSection: 1 })
		expect(scanSwiftSource(view('View'))).toEqual({})
	})

	it('allows non-text icon frames and semantic HareColors', () => {
		const source = `
			import SwiftUI
			struct CleanDemo: View {
				var body: some View {
					Image(systemName: "sparkles")
						.frame(width: 24, height: 24)
						.foregroundStyle(HareColors.accent)
				}
			}
		`
		expect(scanSwiftSource(source)).toEqual({})
	})

	it('enforces shrink-only baseline and passes on ratcheted reductions', () => {
		rmSync(SCRATCH, { recursive: true, force: true })
		mkdirSync(path.join(SCRATCH, 'apps/apple/Hare'), { recursive: true })
		mkdirSync(path.join(SCRATCH, 'docs'), { recursive: true })
		try {
			writeFileSync(
				path.join(SCRATCH, 'docs/apple-ui-hygiene-baseline.json'),
				JSON.stringify({ files: { 'Sample.swift': { colorLiteral: 1 } } }),
			)
			writeFileSync(
				path.join(SCRATCH, 'apps/apple/Hare/Sample.swift'),
				'let c = Color(red: 1, green: 0, blue: 0)\n',
			)
			expect(checkAppleUiHygiene({ root: SCRATCH }).ok).toBe(true)

			// Ratcheting down to 0 passes
			writeFileSync(
				path.join(SCRATCH, 'apps/apple/Hare/Sample.swift'),
				'let c = HareColors.error\n',
			)
			expect(checkAppleUiHygiene({ root: SCRATCH }).ok).toBe(true)

			// Adding a new violation fails
			writeFileSync(
				path.join(SCRATCH, 'apps/apple/Hare/NewView.swift'),
				'let c = Color(red: 0.5, green: 0.5, blue: 0.5)\n',
			)
			const failed = checkAppleUiHygiene({ root: SCRATCH })
			expect(failed.ok).toBe(false)
			expect(failed.errors[0]).toContain('NewView.swift: colorLiteral increased (1 > baseline 0)')
		} finally {
			rmSync(SCRATCH, { recursive: true, force: true })
		}
	})

	it('passes on the checked-in apps/apple/Hare baseline', () => {
		const res = checkAppleUiHygiene()
		expect(res.ok).toBe(true)
		expect(res.filesChecked).toBeGreaterThan(20)
	})
})
