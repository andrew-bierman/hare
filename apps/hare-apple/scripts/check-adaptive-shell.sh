#!/usr/bin/env bash
# Linux-compatible structural checks for the adaptive Duo / large-display navigation shell.
#
# SwiftUI/Xcode are unavailable on Linux, so this validates the parts of the shell
# (RootView.swift, AppSplitView.swift, AppTabView.swift, HareApp.swift) that can be
# checked reliably with a Swift-aware delimiter scanner and symbol/behavior checks.
#
# Usage: check-adaptive-shell.sh [path/to/Hare]

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
HARE_DIR="${1:-$REPO_ROOT/apps/hare-apple/Hare}"

if [[ $# -gt 1 ]]; then
	echo "Usage: $0 [path/to/Hare]" >&2
	exit 2
fi

if [[ ! -d "$HARE_DIR" ]]; then
	echo "check-adaptive-shell: Hare directory not found: $HARE_DIR" >&2
	exit 2
fi

if ! command -v python3 >/dev/null 2>&1; then
	echo "check-adaptive-shell: python3 is required" >&2
	exit 2
fi

python3 - "$HARE_DIR" <<'PY'
import re
import sys
from pathlib import Path

hare = Path(sys.argv[1])
owned = ["RootView.swift", "AppSplitView.swift", "AppTabView.swift", "HareApp.swift"]
sources = {}
for name in owned:
    path = hare / name
    if not path.is_file():
        print(f"FAIL: missing {name}")
        sys.exit(1)
    sources[name] = path.read_text(encoding="utf-8")


class SwiftScanner:
    """Scans Swift source far enough to balance delimiters and skip comments/strings."""

    def __init__(self, source):
        self.s = source
        self.errors = []
        self.stack = []
        self.pairs = {}

    def line(self, index):
        return self.s.count("\n", 0, index) + 1

    def skip_block_comment(self, i):
        n = len(self.s)
        start = self.line(i)
        depth = 0
        while i < n:
            if self.s.startswith("/*", i):
                depth += 1
                i += 2
            elif self.s.startswith("*/", i):
                depth -= 1
                i += 2
                if depth == 0:
                    return i
            else:
                i += 1
        self.errors.append(f"unterminated block comment at line {start}")
        return n

    def scan_string(self, i, hashes, multiline):
        start = self.line(i)
        n = len(self.s)
        escape_prefix = "\\" + "#" * hashes
        if multiline:
            close = '"""' + "#" * hashes
            i += 3
        else:
            close = '"' + "#" * hashes
            i += 1

        while i < n:
            if self.s.startswith(close, i):
                return i + len(close)
            if self.s.startswith(escape_prefix, i):
                j = i + len(escape_prefix)
                if j < n and self.s[j] == "(":
                    i = self.scan_code(j + 1, stop=")", base_len=len(self.stack))
                    continue
                i = min(n, j + 1)
                continue
            if not multiline and self.s[i] == "\n":
                self.errors.append(f"unterminated string literal at line {start}")
                return i
            i += 1

        self.errors.append(f"unterminated string literal at line {start}")
        return n

    def scan_code(self, i, stop=None, base_len=None):
        n = len(self.s)
        if base_len is None:
            base_len = len(self.stack)

        matching_open = {")": "(", "]": "[", "}": "{"}

        while i < n:
            c = self.s[i]

            if stop is not None and c == stop and len(self.stack) == base_len:
                return i + 1

            if c == "/" and i + 1 < n and self.s[i + 1] == "/":
                j = self.s.find("\n", i + 2)
                i = n if j < 0 else j + 1
                continue

            if c == "/" and i + 1 < n and self.s[i + 1] == "*":
                i = self.skip_block_comment(i)
                continue

            if c == '"':
                i = self.scan_string(i, 0, self.s.startswith('"""', i))
                continue

            if c == "#":
                j = i
                while j < n and self.s[j] == "#":
                    j += 1
                if j < n and self.s[j] == '"':
                    hashes = j - i
                    i = self.scan_string(j, hashes, self.s.startswith('"""', j))
                    continue
                i += 1
                continue

            if c in "([{":
                self.stack.append((c, i, self.line(i)))
                i += 1
                continue

            if c in ")]}":
                want = matching_open[c]
                if not self.stack:
                    self.errors.append(f"unmatched '{c}' at line {self.line(i)}")
                elif self.stack[-1][0] != want:
                    op, _, op_line = self.stack[-1]
                    self.errors.append(
                        f"mismatched '{c}' at line {self.line(i)} (open '{op}' at line {op_line})"
                    )
                    self.stack.pop()
                else:
                    op, op_index, _ = self.stack.pop()
                    self.pairs[op_index] = i
                    self.pairs[i] = op_index
                i += 1
                continue

            i += 1

        if stop is not None:
            self.errors.append(f"unterminated interpolation at line {self.line(i)}")
        return i


scanners = {}
for name, text in sources.items():
    scanner = SwiftScanner(text)
    scanner.scan_code(0)
    for op, _, op_line in scanner.stack:
        scanner.errors.append(f"unclosed '{op}' opened at line {op_line}")
    scanners[name] = scanner

failures = []


def check(name, ok, detail=""):
    if ok:
        print(f"PASS: {name}")
    else:
        print(f"FAIL: {name}" + (f" — {detail}" if detail else ""))
        failures.append(name)


def block_for(name, pattern):
    text = sources[name]
    match = re.search(pattern, text, re.M)
    if not match:
        return None
    brace = text.find("{", match.end())
    if brace == -1:
        return None
    close = scanners[name].pairs.get(brace)
    if close is None:
        return None
    return text[match.start() : close + 1]


def code_only(text):
    """Removes comments and string literals so checks miss doc-comment mentions."""
    out = []
    i = 0
    n = len(text)
    while i < n:
        c = text[i]
        if c == "/" and i + 1 < n and text[i + 1] == "/":
            j = text.find("\n", i + 2)
            i = n if j < 0 else j
            continue
        if c == "/" and i + 1 < n and text[i + 1] == "*":
            depth = 0
            while i < n:
                if text.startswith("/*", i):
                    depth += 1
                    i += 2
                elif text.startswith("*/", i):
                    depth -= 1
                    i += 2
                    if depth == 0:
                        break
                else:
                    i += 1
            continue
        if c == '"':
            i += 1
            while i < n:
                if text[i] == "\\":
                    i += 2
                    continue
                if text[i] == '"':
                    i += 1
                    break
                i += 1
            out.append('""')
            continue
        out.append(c)
        i += 1
    return "".join(out)


# 1. Delimiters are balanced in every owned shell file.
for name in owned:
    scanner = scanners[name]
    if scanner.errors:
        check(f"{name}: balanced braces/parens/brackets", False, "; ".join(scanner.errors[:5]))
    else:
        check(f"{name}: balanced braces/parens/brackets", True)

root = sources["RootView.swift"]
root_code = code_only(root)
split = sources["AppSplitView.swift"]
split_code = code_only(split)
tabs = sources["AppTabView.swift"]
tabs_code = code_only(tabs)
app = sources["HareApp.swift"]
app_code = code_only(app)

# 2. One adaptive container on iOS; no compact/regular shell swap in RootView.
main = block_for("RootView.swift", r"(?m)^\s*struct\s+MainView\b") or ""
main_code = code_only(main)
check(
    "RootView uses AppTabView for iOS and AppSplitView for macOS",
    bool(
        re.search(r"#if\s+os\(macOS\)\s*AppSplitView\(\)\s*#else\s*AppTabView\(\)\s*#endif", main_code)
    ),
    "expected MainView to pick AppSplitView on macOS and AppTabView elsewhere",
)
check(
    "RootView does not swap shells by horizontalSizeClass",
    "horizontalSizeClass" not in main_code and "sizeClass" not in main_code,
    "compact/regular should be handled inside the adaptive containers",
)
check(
    "AppSection.listsAgents and appearsAsCompactTab are defined once",
    bool(
        re.search(r"var\s+listsAgents\s*:\s*Bool", root_code)
        and re.search(r"var\s+appearsAsCompactTab\s*:\s*Bool", root_code)
        and "var listsAgents" not in split_code
    ),
    "expected the shared section helpers in RootView.swift only",
)

# 3. AppTabView uses the iOS 18 Tab API with a sidebarAdaptable shell.
tabview = block_for("AppTabView.swift", r"(?m)^\s*struct\s+AppTabView\b") or ""
tabview_code = code_only(tabview)
check(
    "AppTabView uses .tabViewStyle(.sidebarAdaptable)",
    ".tabViewStyle(.sidebarAdaptable)" in tabview_code,
    "expected sidebarAdaptable on the tab shell",
)
check(
    "AppTabView uses Tab(...) values, not .tabItem",
    bool(re.search(r"\bTab\s*\(", tabview_code)) and ".tabItem" not in tabview_code,
)
check(
    "compact width keeps Home, Agents and Account tabs; regular adds Members and Usage",
    bool(
        "sizeClass != .compact" in tabview_code
        and re.search(r'TabSection\s*\(\s*"Organization"\s*\)', tabview)
        and all(
            f"AppSection.{section}" in tabview_code
            for section in ["home", "agents", "members", "usage", "account"]
        )
        and re.search(r"appearsAsCompactTab", tabview_code)
    ),
    "expected conditional TabSection with Members/Usage and compact tab reset",
)
check(
    "regular-only tab resets to Account when folding to compact",
    bool(
        re.search(r"onChange\s*\(\s*of:\s*sizeClass", tabview_code)
        and re.search(
            r"compactTab\s*=\s*regularSection\.appearsAsCompactTab\s*\?\s*regularSection\s*:\s*\.account",
            tabview_code,
        )
    ),
)
check(
    "AppTabView preserves both SceneStorage selections",
    bool('@SceneStorage("tab")' in tabview and '@SceneStorage("section")' in tabview),
)
check(
    "Home and Agents use AgentSplitView",
    len(re.findall(r"\bTab\s*\(\s*AppSection\.(?:home|agents)\.title", tabview)) == 2
    and tabview_code.count("AgentSplitView") >= 2,
)

# 4. iOS 27 sidebar placement and availability are gated with fallbacks.
placement = block_for("AppTabView.swift", r"(?m)^\s*func\s+sidebarFirstTabBarPlacement\b") or ""
placement_code = code_only(placement)
check(
    "iOS 27 defaultTabBarPlacement(.sidebar) is behind #available with a fallback",
    bool(
        re.search(r"#available\s*\(\s*iOS\s+27\.0\s*,\s*\*\s*\)", placement_code)
        and "defaultTabBarPlacement(.sidebar)" in placement_code
        and re.search(r"else\s*\{\s*self\s*\}", placement_code)
    ),
    "expected #available(iOS 27.0, *) around defaultTabBarPlacement(.sidebar) and an else fallback",
)
sidebar_account = block_for("AppTabView.swift", r"(?m)^\s*(?:private\s+)?struct\s+SidebarAwareAccountView\b") or ""
check(
    "isTabViewSidebarAvailable is read in iOS 27-gated Account content",
    bool(
        re.search(
            r"@available\s*\(\s*iOS\s+27\.0\s*,\s*\*\s*\)[\s\S]{0,400}?struct\s+SidebarAwareAccountView",
            tabs,
        )
        and "isTabViewSidebarAvailable" in sidebar_account
    ),
    "expected @available(iOS 27.0, *) SidebarAwareAccountView reading isTabViewSidebarAvailable",
)
account_view = block_for("AppTabView.swift", r"(?m)^\s*(?:private\s+)?struct\s+AccountTab\b") or ""
account_code = code_only(account_view)
compact_account = block_for("AppTabView.swift", r"(?m)^\s*(?:private\s+)?struct\s+CompactAwareAccountView\b") or ""
check(
    "Account keeps Members/Usage reachable on compact width and pre-27 systems",
    "showsOrgPages: sizeClass == .compact" in code_only(compact_account)
    and re.search(r"#available\s*\(\s*iOS\s+27\.0\s*,\s*\*\s*\)", account_code) is not None,
    "expected compact Account links and a pre-iOS-27 fallback view",
)

# 5. AgentSplitView collapses cleanly and keeps safe areas with the system.
agent_split = block_for("AppSplitView.swift", r"(?m)^\s*struct\s+AgentSplitView\b") or ""
agent_code = code_only(agent_split)
check(
    "AgentSplitView uses NavigationSplitView with columnVisibility and preferredCompactColumn",
    bool(
        re.search(r"NavigationSplitView\s*\(\s*columnVisibility:", agent_code)
        and "preferredCompactColumn:" in agent_code
        and "navigationSplitViewColumnWidth" in agent_code
    ),
)
check(
    "AgentSplitView drops list selection on compact and pushes through agentDestination",
    bool(
        re.search(r"let\s+selection\s*:\s*Binding<Agent\.ID\?>\?\s*=\s*isCompact\s*\?\s*nil", agent_code)
        and "agentDestination(when: isCompact)" in agent_code
        and re.search(r"if\s+newValue\s*==\s*\.compact\s*\{\s*preferredCompactColumn\s*=\s*\.sidebar\s*\}", agent_code)
    ),
    "expected nil selection on compact, conditional destination and sidebar fallback on fold",
)
check(
    "AppSplitView reuses AgentChatDetail and sizes its list column",
    "AgentChatDetail(agent: model.selectedAgent)" in split_code
    and "navigationSplitViewColumnWidth" in split_code,
)

agent_destination = code_only(
    block_for("AppTabView.swift", r"(?m)^private\s+struct\s+AgentDestination\b") or ""
)
check(
    "compact chat push records selectedAgentID so unfolding keeps the open chat",
    re.search(
        r"\.onAppear\s*\{[\s\S]{0,400}?if\s+model\.selectedAgentID\s*!=\s*id\s*\{\s*model\.selectedAgentID\s*=\s*id\s*\}",
        agent_destination,
    )
    is not None,
    "AgentDestination must record the pushed agent in the model for the regular detail column",
)

# 6. No double-applied safe areas or fixed breakpoints in the shell.
for name in owned:
    code = code_only(sources[name])
    check(
        f"{name}: leaves safe areas to system containers",
        not re.search(r"\bGeometryReader\b|\bsafeAreaInsets\b|\bignoresSafeArea\b", code)
        and ".safeAreaInset(edge: .top)" not in code
        and ".safeAreaInset(edge: .bottom)" not in code,
        "shell files must not read GeometryProxy.safeAreaInsets or pin top/bottom insets",
    )
    check(
        f"{name}: no device-name or fixed-size breakpoints",
        not re.search(r"\bUIDevice\b|\bUIScreen\b|\bhorizontalSizeClass\s*==\s*\.regular", code),
        "let containers adapt; size class may choose content, not fixed device checks",
    )

if failures:
    print(f"\n{len(failures)} check(s) failed")
    sys.exit(1)
print("\nAll adaptive shell checks passed")
PY
