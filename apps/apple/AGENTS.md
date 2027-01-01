# Hare Apple app: agent rules

See [README.md](README.md) for the architecture, build and test commands.

## Native SwiftUI / Apple HIG

One stock SwiftUI app for iPhone, iPad and Mac, with small Watch and TV apps beside it. Use the system's own structure; don't draw a replacement for it.

**Never** pin a custom header, banner, notice or status bar outside the `ScrollView`, `List` or `Form`. That rules out
a `VStack` sibling above or below it, `.safeAreaInset(edge: .top)`, a `.background(.bar)` strip and a
`pinnedViews` header. The only bottom insets are the chat composer, the call controls and the Mac inspector's settings buttons.

| To show | Use |
| --- | --- |
| A screen's title | `NavigationStack` with `.navigationTitle` (`.navigationSubtitle` needs `#available(iOS 26, *)`) |
| Something that needs the member, or a connection state | A `.toolbar` item, shown only while it applies |
| Its details and actions | A `.sheet` or `.popover` holding a `List` or `Form`; secondary actions go in a `Menu` |
| A failed action, such as a save | `.alert` |
| A notice about the content, such as a failed reply | A row inside the scroll content, where it happened |
| Settings and grouped rows | `Form` / `List` with `Section`, `Label` and `LabeledContent`, not hand-drawn cards |
| Nothing to show, or a screen that can't load | `ContentUnavailableView`, with its actions |

`testNothingIsPinnedAboveTheThread` in `HareUITests` enforces this for the chat. Extend it when a new notice is added.

## Large displays, iPhone Duo and folds

Choose layout from the current size classes, the width proposed to the view and Dynamic Type. Never branch on a
device model, orientation, fixed screen size or global screen bounds. The shell keeps one container across compact
and wide layouts: `AppTabView` uses `TabView` with `.sidebarAdaptable` on iOS (three tabs on compact iPhone, a
sidebar with Members and Usage at regular width), each tab owning one `NavigationStack` that pushes the chat, and
the Mac uses `AppSplitView`. Navigation selection is per window (`@SceneStorage`), never on `AppModel`, so
multiple windows on macOS and iPadOS stay independent. Preserve selection and navigation state when the width class changes across a fold,
rotation or Split View; `.defaultTabBarPlacement(.sidebar)` needs `#available(iOS 27.0, *)` guarded with
`#if compiler(>=6.4)` for Xcode 26 compatibility.

- Shared layout math lives in `HareKit`: `makeLayoutMetrics(width:widthClass:isAccessibilitySize:)` returns a
  readable `contentWidth` (700pt cap), row-major `columnCount` / `columnWidth` and `usesSplitLayout`. Feed it the
  proposed width (`.onGeometryChange`), not screen bounds. Compact width and accessibility Dynamic Type sizes stay
  in one column; regular width reflows rows into two columns once two columns and the gutter fit.
- Keep long lists and forms readable with `.readableListWidth()`: the list and its background stay full width
  and only the rows are held to `AdaptiveLayoutMetrics.defaultReadableWidth`. Never put `.frame(maxWidth:)` on a
  `List`, `Form` or the stack holding one; it cuts the grouped background to a strip and strands the title.
  A frame is still right for content without a background of its own, such as sign-in and empty states. Keep
  interactive state and selection above any grid or `AnyLayout` branch, and keep stable `ForEach` identity.
- Use `List`, `Form`, `GroupBox`, system button styles and AI Elements components. Glass is only for controls that
  float above the thread (composer, jump button, skill list). `bun run check:apple-ui-hygiene` fails on a new
  hand-made background, border, shadow or glass; its baseline lists the few that are needed.
- On iOS, agent settings open in a sheet. The Mac uses `.inspector` and keeps the settings' buttons at its foot: the
  window toolbar lies over the inspector's divider, which takes the clicks of a button it crosses.
- Compact iPhone keeps the same single-column flows and navigation as before; don't require a wide screen to reach
  a page or action.
- Safe areas around folds, camera regions and rounded corners are asymmetric: let standard containers and
  directional safe areas place content and controls. Don't read `GeometryProxy.safeAreaInsets`, subtract or
  re-apply insets, or add `.ignoresSafeArea()` to lists and forms. The shell and stock bars own the insets. The ban
  on pinning headers, banners and notices outside scroll content still applies.
- UI tests keep compact flows green on iPhone and cover regular width in `SplitViewUITests` (iPad and Mac) and
  `AdaptiveLayoutUITests` (iPad). Sidebar items may surface as buttons, cells or static text; use
  `sidebarItem(_:in:)`. PRs skip the macOS jobs, so start `ci.yml` by hand to run them on a branch.
  SwiftUI/Xcode are not available on Linux, so `HareKit` unit tests cover the layout math.
- **iPhone Duo vertical bars**: A chat hides the tab bar at compact width; nothing else hides a bar. Never hide action bars with `.toolbar(.hidden, ...)` or add hand-built bottom/overlay action bars; use `Button("Title", systemImage: ...)` on every toolbar/sheet action, reuse `AdaptiveToolbar.swift` gated with `#if os(iOS) && compiler(>=6.4)` + `#available(iOS 27.0/27.1, *)`, and verify iOS UI PRs with an `iPhone Duo` Simulator build on `macmini-andrew` (see [REVIEW.md](REVIEW.md)).

## Watch, TV and CarPlay

- Shared logic goes in `HareKit`, never copied into `HareWatch/` or `HareTV/`.
- Don't open a WebSocket on watchOS. It works in the simulator and fails on a real watch.
- Default builds must not mention CarPlay in code that compiles, `Info.plist` or the entitlements. Keep it behind
  `ENABLE_CARPLAY`.
