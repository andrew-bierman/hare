import type { Locator, Page, TestInfo } from "@playwright/test";
import { createAgent, expect, openSidebar, scrollUntilVisible, test } from "./fixtures";
import { CROWDED_AGENTS, crowdedMember } from "./seed";

const VIEWPORTS = [
	{ name: "phone-375", width: 375, height: 740 },
	{ name: "mobile-390", width: 390, height: 844 },
	{ name: "desktop-1280", width: 1280, height: 800 },
];

/** Interactive controls whose centre point is covered by some other element. */
async function occluded(page: Page) {
	return page.evaluate(() => {
		const out: string[] = [];
		for (const el of document.body.querySelectorAll(
			'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [role="switch"], [role="combobox"], [role="tab"]',
		)) {
			if (el.closest('[aria-hidden="true"], .sr-only')) continue;
			const style = getComputedStyle(el);
			if (
				style.display === "none" ||
				style.visibility === "hidden" ||
				style.opacity === "0" ||
				style.pointerEvents === "none"
			)
				continue;
			const r = el.getBoundingClientRect();
			if (r.width <= 1 || r.height <= 1) continue;
			// Inline links wrap across lines, so sample each painted fragment (getClientRects)
			// rather than the union rect: the control is occluded only if no fragment's centre
			// lands on it (or one of its descendants).
			const fragments = Array.from(el.getClientRects()).filter((f) => f.width > 1 && f.height > 1);
			if (fragments.length === 0) continue;
			let coveredBy: Element | null = null;
			let hit = false;
			for (const f of fragments) {
				for (const fx of [0.5, 0.25, 0.75]) {
					const cx = f.left + f.width * fx;
					const cy = f.top + f.height / 2;
					if (cx < 0 || cy < 0 || cx > innerWidth || cy > innerHeight) continue;
					const top = document.elementFromPoint(cx, cy);
					if (top && (top === el || el.contains(top))) {
						hit = true;
						break;
					}
					if (!coveredBy && top) coveredBy = top;
				}
				if (hit) break;
			}
			if (hit || !coveredBy) continue;
			out.push(
				`${el.tagName.toLowerCase()}(${el.textContent?.trim().slice(0, 24)}) covered by ${coveredBy.tagName.toLowerCase()}`,
			);
		}
		return out.slice(0, 8);
	});
}

async function horizontalOverflow(page: Page) {
	return page.evaluate(() => ({
		scrollWidth: document.scrollingElement?.scrollWidth ?? document.documentElement.scrollWidth,
		innerWidth,
	}));
}

type FocusStop = { name: string; visible: boolean };

async function describeFocus(page: Page): Promise<FocusStop | null> {
	return page.evaluate(() => {
		const el = document.activeElement as HTMLElement | null;
		if (!el || el === document.body) return null;
		// Only interactive controls count: focusable chart wrappers etc. are not controls.
		const interactive =
			el.matches("a[href], button, input, select, textarea") ||
			["switch", "combobox", "tab", "menuitem", "link", "button"].includes(
				el.getAttribute("role") ?? "",
			);
		if (!interactive) return null;
		const style = getComputedStyle(el);
		return {
			name:
				el.getAttribute("aria-label")?.trim() ||
				el.textContent?.trim().slice(0, 40) ||
				el.tagName.toLowerCase(),
			visible: style.outlineStyle !== "none" || style.boxShadow !== "none",
		};
	});
}

async function tabStops(page: Page, count: number): Promise<FocusStop[]> {
	const stops: FocusStop[] = [];
	for (let i = 0; i < count; i++) {
		await page.keyboard.press("Tab");
		const stop = await describeFocus(page);
		if (stop) stops.push(stop);
	}
	return stops;
}

// Named "<org> Organization"; the user button also holds the member's name, so match on the suffix.
const orgSwitcher = (page: Page) => page.getByRole("button", { name: /Organization$/ });
const sidebarTrigger = (page: Page) => page.locator('[data-sidebar="trigger"]');

/** `control` gains a visible outline, ring or border on keyboard focus (drawn on `ring` if given). */
async function expectFocusIndicator(control: Locator, ring = control) {
	const indicator = () =>
		ring.evaluate((el) => {
			const s = getComputedStyle(el);
			return [s.outline, s.boxShadow, s.borderColor].join(" | ");
		});
	await expect(control).not.toBeFocused();
	const unfocused = await indicator();
	await control.focus();
	await expect(control).toBeFocused();
	await expect
		.poll(indicator, { message: `${control.toString()} shows keyboard focus` })
		.not.toBe(unfocused);
}

/** Tab from the last control in an open sheet wraps to the first, and Shift+Tab goes back. */
async function expectFocusTrapped(page: Page, { first, last }: { first: Locator; last: Locator }) {
	await last.focus();
	await page.keyboard.press("Tab");
	await expect(first).toBeFocused();
	await page.keyboard.press("Shift+Tab");
	await expect(last).toBeFocused();
}

test("the shell loads with the home dashboard and the org switcher", async ({
	page,
	member,
	isMobile,
}) => {
	await page.goto("/");
	await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
	await openSidebar(page, isMobile);
	await expect(page.getByRole("link", { name: "Home" })).toBeVisible();
	await expect(page.getByRole("link", { name: "Agents" })).toBeVisible();

	// Create a second org, which becomes active, then switch back to the personal one.
	await expect(orgSwitcher(page)).toContainText(member.user.name);
	await orgSwitcher(page).click();
	await page.getByRole("menuitem", { name: "Create organization" }).click();
	await page.getByLabel("Name").fill("Second org");
	await page
		.getByRole("button", { name: /create/i })
		.last()
		.click();
	await openSidebar(page, isMobile);
	await expect(orgSwitcher(page)).toContainText("Second org");
	await orgSwitcher(page).click();
	await page.getByRole("menuitem", { name: member.user.name }).click();
	await openSidebar(page, isMobile);
	await expect(orgSwitcher(page)).toContainText(member.user.name);
});

test("a long agents list scrolls to its last agent", async ({ page, context }) => {
	// Read-only, so every run shares the one crowded member.
	await context.addCookies([(await crowdedMember()).cookie]);
	await page.goto("/agents");
	const agents = page.getByRole("link", { name: /Seeded agent/ });
	await expect(agents).toHaveCount(CROWDED_AGENTS);
	await scrollUntilVisible(page, agents.last());
});

test.describe("shell fits and is keyboard-navigable", () => {
	test.skip(
		({ isMobile }) => isMobile,
		"sets its own viewports; runs once, on the desktop project",
	);

	for (const vp of VIEWPORTS) {
		test(`shell controls are unoccluded, overflow-free and Tab-reachable at ${vp.name} (${vp.width}px)`, async ({
			page,
			member: _,
		}, testInfo: TestInfo) => {
			await page.setViewportSize({ width: vp.width, height: vp.height });
			await page.goto("/");
			await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
			await openSidebar(page, vp.width < 768);
			await expect(page.getByRole("link", { name: "Home" })).toBeVisible();
			await expect(page.getByRole("link", { name: "Agents" })).toBeVisible();
			const overflow = await horizontalOverflow(page);
			expect(
				overflow.scrollWidth,
				`${vp.name}: document.scrollingElement.scrollWidth (${overflow.scrollWidth}) exceeds innerWidth (${overflow.innerWidth})`,
			).toBeLessThanOrEqual(overflow.innerWidth);
			expect(await occluded(page), `${vp.name}: shell controls are occluded`).toEqual([]);
			const shot = await page.screenshot({ fullPage: false });
			await testInfo.attach(`shell-${vp.name}`, { body: shot, contentType: "image/png" });
			// Keyboard: Tab reaches the shell controls in order, with a visible focus indicator.
			await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
			const stops = await tabStops(page, 12);
			expect(
				stops.length,
				`${vp.name}: Tab should reach at least 4 controls`,
			).toBeGreaterThanOrEqual(4);
			expect(
				new Set(stops.map((s) => s.name)).size,
				`${vp.name}: Tab must not be trapped`,
			).toBeGreaterThanOrEqual(4);
			expect(
				stops.every((s) => s.visible),
				`${vp.name}: every focused control must show a focus indicator`,
			).toBe(true);
			expect(
				stops.some((s) => /Toggle Sidebar|Home|Agents/.test(s.name)),
				`${vp.name}: Tab should reach a shell control: ${stops.map((s) => s.name).join(" -> ")}`,
			).toBe(true);
		});
	}
});

test.describe("keyboard", () => {
	test.describe("desktop", () => {
		test.skip(({ isMobile }) => isMobile, "the sidebar is a sheet on phones");

		test("Tab walks the desktop shell in order and skips the rail", async ({ page, member }) => {
			await page.goto("/");
			const sidebar = page.locator('[data-slot="sidebar-container"]');
			const stops = [
				orgSwitcher(page),
				sidebar.getByRole("button", { name: "Search", exact: true }),
				...["Home", "Agents"].map((name) => sidebar.getByRole("link", { name, exact: true })),
				sidebar.getByRole("button", { name: member.user.email }),
				sidebarTrigger(page),
			];
			for (const stop of stops) {
				await page.keyboard.press("Tab");
				await expect(stop).toBeFocused();
			}
			await expectFocusIndicator(sidebar.getByRole("link", { name: "Agents", exact: true }));
		});

		test("command palette switches agents and global keyboard shortcuts navigate", async ({
			page,
			member: _,
		}) => {
			const targetId = await createAgent(page, "Assistant", "Zephyr Navigator");
			await page.goto("/");
			await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();

			await page.keyboard.press("Control+j");
			const palette = page.getByRole("dialog", { name: "Quick switch & commands" });
			await expect(palette).toBeVisible();
			const search = palette.getByPlaceholder("Jump to agent, page, or action…");
			await search.fill("Zephyr Navigator");
			await expect(palette.getByRole("option", { name: /Zephyr Navigator/ })).toBeVisible();
			await page.keyboard.press("Enter");
			await expect(page).toHaveURL(new RegExp(`/chat/${targetId}$`));
			await expect(
				page.getByRole("heading", { name: "Zephyr Navigator", exact: true }),
			).toBeVisible();

			await page.locator("h1").click();
			await page.keyboard.press("g");
			await page.keyboard.press("u");
			await expect(page).toHaveURL(/\/usage$/);
			await expect(page.getByRole("heading", { name: "Usage" })).toBeVisible();

			await page.keyboard.press("?");
			const shortcuts = page.getByRole("dialog", { name: "Keyboard shortcuts" });
			await expect(shortcuts).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(shortcuts).toBeHidden();
		});
	});

	test("the org and user menus open with Enter and give focus back on Escape", async ({
		page,
		member,
		isMobile,
	}) => {
		await page.goto("/");
		await openSidebar(page, isMobile);
		for (const [button, item] of [
			[orgSwitcher(page), "Create organization"],
			[page.getByRole("button", { name: member.user.email }), "Sign out"],
		] as const) {
			await button.focus();
			await page.keyboard.press("Enter");
			await expect(page.getByRole("menuitem", { name: item })).toBeVisible();
			await expect(page.getByRole("menuitem").first()).toBeFocused();
			await page.keyboard.press("Escape");
			await expect(page.getByRole("menu")).toBeHidden();
			await expect(button).toBeFocused();
		}
	});

	test.describe("phone", () => {
		test.skip(({ isMobile }) => !isMobile, "the sidebar is only a sheet on phones");

		test("the phone sidebar traps focus and closes on Escape", async ({ page, member }) => {
			await page.goto("/");
			await sidebarTrigger(page).focus();
			await page.keyboard.press("Enter");
			const sheet = page.getByRole("dialog", { name: "Sidebar" });
			await expect(sheet).toBeVisible();
			await expectFocusTrapped(page, {
				first: orgSwitcher(page),
				last: sheet.getByRole("button", { name: member.user.email }),
			});
			await page.keyboard.press("Escape");
			await expect(sheet).toBeHidden();
		});
	});

	test("chat controls show focus and the agent panel traps it", async ({ page, member: _ }) => {
		const agentId = await createAgent(page, "Assistant", "Keyboard check");
		await page.goto(`/chat/${agentId}`);
		const agentMenu = page.getByRole("button", { name: "Keyboard check" });
		const composer = page.getByRole("textbox", { name: "Message" });
		await expect(agentMenu).toBeVisible();
		await expectFocusIndicator(sidebarTrigger(page));
		await expectFocusIndicator(
			composer,
			page.locator('[data-slot="input-group"]').filter({ has: composer }),
		);
		await expectFocusIndicator(agentMenu);

		await page.keyboard.press("Enter");
		await page.getByRole("menuitem", { name: /^Details/ }).press("Enter");
		const sheet = page.getByRole("dialog", { name: "Keyboard check" });
		await expect(sheet).toBeVisible();
		await expect(sheet.locator(":focus")).toHaveCount(1);
		await expectFocusTrapped(page, {
			first: sheet.getByRole("link", { name: "All settings" }).first(),
			last: sheet.getByRole("button", { name: "Close" }),
		});
		await page.keyboard.press("Escape");
		await expect(sheet).toBeHidden();
	});

	test("arrow keys move through the settings tabs", async ({ page, member: _ }) => {
		const agentId = await createAgent(page, "Assistant", "Tabs check");
		await page.goto(`/settings/${agentId}`);
		await page.getByRole("tab", { name: "General" }).focus();
		for (const [key, name] of [
			["ArrowRight", "Capabilities"],
			["End", "Advanced"],
			["ArrowRight", "General"],
		]) {
			await page.keyboard.press(key);
			const tab = page.getByRole("tab", { name, exact: true });
			await expect(tab).toBeFocused();
			await expect(tab).toHaveAttribute("aria-selected", "true");
		}
	});

	test("closing a sheet returns focus to the button that opened it", async ({
		page,
		member: _,
		isMobile,
	}) => {
		const agentId = await createAgent(page, "Assistant", "Focus return check");
		await page.goto(`/chat/${agentId}`);
		const agentMenu = page.getByRole("button", { name: "Focus return check" });
		await agentMenu.focus();
		await page.keyboard.press("Enter");
		await page.getByRole("menuitem", { name: /^Details/ }).press("Enter");
		await expect(page.getByRole("dialog")).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(page.getByRole("dialog")).toBeHidden();
		await expect(agentMenu).toBeFocused();
		const openers = isMobile ? [sidebarTrigger(page)] : [];
		for (const opener of openers) {
			await opener.focus();
			await page.keyboard.press("Enter");
			await expect(page.getByRole("dialog")).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(page.getByRole("dialog")).toBeHidden();
			await expect(opener).toBeFocused();
		}
	});
});

test("the phone sidebar closes once it has taken you somewhere", async ({
	page,
	isMobile,
	member: _,
}) => {
	test.skip(!isMobile, "the sidebar is only an overlay on phones");
	await page.goto("/usage");
	await openSidebar(page, isMobile);
	const sheet = page.getByRole("dialog", { name: "Sidebar" });
	await sheet.getByRole("link", { name: "Members" }).click();
	await expect(page).toHaveURL(/\/members$/);
	await expect(sheet).toBeHidden();
});

test.describe("sidebar persistence, palette new tab, and setup pane width", () => {
	test.skip(({ isMobile }) => isMobile, "desktop sidebar and command palette");

	test("collapsed sidebar survives a reload without hydration errors", async ({
		page,
		member: _,
	}) => {
		await page.goto("/");
		const sidebar = page.locator('[data-slot="sidebar"]');
		await expect(sidebar).toHaveAttribute("data-state", "expanded");
		await sidebarTrigger(page).click();
		await expect(sidebar).toHaveAttribute("data-state", "collapsed");

		await page.reload();
		await expect(sidebar).toHaveAttribute("data-state", "collapsed");
	});

	test("ctrl-click in the command palette opens a new page and leaves the current one", async ({
		page,
		context,
		member: _,
	}) => {
		await page.goto("/");
		await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();

		await page.keyboard.press("Control+j");
		const palette = page.getByRole("dialog", { name: "Quick switch & commands" });
		await expect(palette).toBeVisible();
		await palette.getByPlaceholder("Jump to agent, page, or action…").fill("Usage");
		const usageOption = palette.getByRole("option", { name: /Usage/ });
		await expect(usageOption).toBeVisible();

		const [newPage] = await Promise.all([
			context.waitForEvent("page"),
			usageOption.click({ modifiers: ["ControlOrMeta"] }),
		]);
		await expect(newPage).toHaveURL(/\/usage$/);
		await expect(newPage.getByRole("heading", { name: "Usage" })).toBeVisible();
		await expect(page).toHaveURL(/\/$/);
		await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
		await newPage.close();
	});

	test("setup view at 800px wide with the sidebar open shows Chat/Configure tabs", async ({
		page,
		member: _,
	}) => {
		await page.setViewportSize({ width: 800, height: 800 });
		await createAgent(page, "Assistant", "Narrow setup check");

		const sidebar = page.locator('[data-slot="sidebar"]');
		await expect(sidebar).toHaveAttribute("data-state", "expanded");
		await expect(page.getByRole("tab", { name: "Chat" })).toBeVisible();
		await expect(page.getByRole("tab", { name: "Configure" })).toBeVisible();
		// The visible pane takes the whole content area, not a share of a split.
		const width = async (name: "Configure" | "Chat") =>
			(await page.getByRole("tabpanel", { name }).boundingBox())?.width ?? 0;
		expect(await width("Configure")).toBeGreaterThan(440);

		await sidebarTrigger(page).click();
		await expect(sidebar).toHaveAttribute("data-state", "collapsed");
		await expect(page.getByRole("tab", { name: "Chat" })).toBeHidden();
		await expect(page.getByRole("textbox", { name: "Name" })).toBeVisible();
		await expect(page.getByPlaceholder(/^Message /)).toBeVisible();
	});
});
