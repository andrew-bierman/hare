# Hare Apple app: agent rules

See [README.md](README.md) for the architecture, build and test commands.

## Native SwiftUI / Apple HIG

One stock SwiftUI app for iPhone, iPad and Mac, with small Watch and TV apps beside it. Use the system's own structure; don't draw a replacement for it.

**Never** pin a custom header, banner, notice or status bar outside the `ScrollView`, `List` or `Form`. That rules out
a `VStack` sibling above or below it, `.safeAreaInset(edge: .top)`, a `.background(.bar)` strip and a
`pinnedViews` header. The only bottom insets are the chat composer and the call controls.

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

## Watch, TV and CarPlay

- Shared logic goes in `HareKit`, never copied into `HareWatch/` or `HareTV/`.
- Don't open a WebSocket on watchOS. It works in the simulator and fails on a real watch.
- Default builds must not mention CarPlay in code that compiles, `Info.plist` or the entitlements. Keep it behind
  `ENABLE_CARPLAY`.
