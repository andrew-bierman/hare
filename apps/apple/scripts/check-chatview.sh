#!/usr/bin/env bash
# Linux-compatible structural checks for the ChatView activity-grouping change.
#
# SwiftUI/Xcode are unavailable on Linux, so this validates the parts of
# ChatView.swift that can be checked reliably with a Swift-aware delimiter
# scanner and symbol/behavior checks.
#
# Usage: check-chatview.sh [path/to/ChatView.swift]

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
DEFAULT_CHATVIEW="$REPO_ROOT/apps/apple/Hare/ChatView.swift"
CHATVIEW_PATH="${1:-$DEFAULT_CHATVIEW}"

if [[ $# -gt 1 ]]; then
	echo "Usage: $0 [path/to/ChatView.swift]" >&2
	exit 2
fi

if [[ ! -f "$CHATVIEW_PATH" ]]; then
	echo "check-chatview: ChatView.swift not found: $CHATVIEW_PATH" >&2
	exit 2
fi

if ! command -v python3 >/dev/null 2>&1; then
	echo "check-chatview: python3 is required" >&2
	exit 2
fi

python3 - "$CHATVIEW_PATH" <<'PY'
import re
import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")


class SwiftScanner:
    """Scans Swift source far enough to balance delimiters and skip comments/strings."""

    def __init__(self, source):
        self.s = source
        self.errors = []
        self.stack = []  # (opening char, index, line)
        self.pairs = {}  # opening index <-> closing index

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
                    # String interpolation contains normal Swift expressions.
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


scanner = SwiftScanner(text)
scanner.scan_code(0)
for op, _, op_line in scanner.stack:
    scanner.errors.append(f"unclosed '{op}' opened at line {op_line}")

failures = []


def check(name, ok, detail=""):
    if ok:
        print(f"PASS: {name}")
    else:
        print(f"FAIL: {name}" + (f" — {detail}" if detail else ""))
        failures.append(name)


def block_for(pattern, description):
    match = re.search(pattern, text, re.M)
    if not match:
        return None
    brace = text.find("{", match.end())
    if brace == -1:
        return None
    close = scanner.pairs.get(brace)
    if close is None:
        return None
    return text[match.start() : close + 1]


# 1. Delimiters are balanced (comments, strings, raw strings and interpolation aware).
if scanner.errors:
    check("balanced braces/parens/brackets", False, "; ".join(scanner.errors[:5]))
else:
    check("balanced braces/parens/brackets", True)

# 2. Grouping helper exists and groups consecutive reasoning + non-approval tool parts.
display_items = block_for(r"(?m)^\s*(?:fileprivate\s+|private\s+)*(?:var|func)\s+displayItems\b", "displayItems")
check(
    "grouping helper `displayItems` present",
    display_items is not None,
    "expected `UIMessage.displayItems`",
)
check(
    "displayItems builds activity groups from identifiedParts",
    bool(
        display_items
        and "identifiedParts" in display_items
        and "isCollapsibleActivity" in display_items
        and re.search(r"\.activity\s*\(", display_items)
        and re.search(r"\.part\s*\(", display_items)
    ),
    "expected displayItems to split runs into .activity(...) and .part(...)",
)

is_collapsible = block_for(r"(?m)^\s*(?:private\s+|fileprivate\s+|static\s+)*func\s+isCollapsibleActivity\b", "isCollapsibleActivity")
check(
    "grouping helper `isCollapsibleActivity` present",
    is_collapsible is not None,
    "expected `UIMessage.isCollapsibleActivity`",
)
check(
    "reasoning parts are collapsible activity",
    bool(is_collapsible and re.search(r"case\s+\.reasoning\s*:\s*(?:return\s+)?true\b", is_collapsible)),
    "expected `case .reasoning: true` in isCollapsibleActivity",
)

message_display_item = block_for(r"(?m)^\s*(?:private\s+)?enum\s+MessageDisplayItem\b", "MessageDisplayItem")
check(
    "MessageDisplayItem has .part and .activity cases",
    bool(message_display_item and re.search(r"\bcase\s+part\s*\(", message_display_item) and re.search(r"\bcase\s+activity\s*\(", message_display_item)),
    "expected `.part(IdentifiedPart)` and `.activity(ActivityGroup)`",
)

message_row = block_for(r"(?m)^\s*(?:private\s+)?struct\s+MessageRow\b", "MessageRow")
check(
    "MessageRow renders displayItems via ActivityGroupRow and PartView",
    bool(
        message_row
        and re.search(r"message\.displayItems\b", message_row)
        and re.search(r"\.activity\s*\(", message_row)
        and re.search(r"ActivityGroupRow\s*\(", message_row)
        and re.search(r"\.part\s*\(", message_row)
        and re.search(r"PartView\s*\(", message_row)
    ),
    "expected MessageRow to iterate message.displayItems and route .activity to ActivityGroupRow",
)

# 3. Approval tools are excluded from collapsing and stay visible via PartView -> ToolRow.
check(
    "approval tools excluded from collapsing",
    bool(
        is_collapsible
        and re.search(r"case\s+\.tool\s*\(\s*let\s+(\w+)\s*\)\s*(?::|where)\s*!\s*\1\.needsApproval\b", is_collapsible)
    ),
    "expected `case .tool(let tool): !tool.needsApproval` (or where) in isCollapsibleActivity",
)

part_view = block_for(r"(?m)^\s*(?:private\s+)?struct\s+PartView\b", "PartView")
check(
    "PartView still renders tool cards",
    bool(part_view and re.search(r"case\s+\.tool\s*\(\s*let\s+\w+\s*\)\s*:\s*ToolRow\s*\(", part_view)),
    "expected `case .tool(let tool): ToolRow(tool: tool)`",
)

tool_row = block_for(r"(?m)^\s*(?:private\s+)?struct\s+ToolRow\b", "ToolRow")
check(
    "ToolRow keeps needsApproval approval UI",
    bool(
        tool_row
        and re.search(r"if\s+\w+\.needsApproval\b", tool_row)
        and re.search(r'Button\s*\(\s*"Approve"', tool_row)
        and re.search(r'Button\s*\(\s*"Deny"', tool_row)
    ),
    "expected approval prompt with Approve/Deny buttons in ToolRow",
)

# 4. Activity pill is compact, collapsed by default, expandable to individual cards.
activity_group = block_for(r"(?m)^\s*(?:private\s+)?struct\s+ActivityGroup\b", "ActivityGroup")
check(
    "ActivityGroup computes reasoning/tool counts for compact title",
    bool(
        activity_group
        and "reasoningCount" in activity_group
        and "toolCount" in activity_group
        and '"tool"' in activity_group
        and '"tools"' in activity_group
        and re.search(r"\bvar\s+title\s*:", activity_group)
    ),
    "expected ActivityGroup with reasoningCount/toolCount title like 'Reasoning · 3 tools'",
)

activity_row = block_for(r"(?m)^\s*(?:private\s+)?struct\s+ActivityGroupRow\b", "ActivityGroupRow")
check(
    "activity pill is collapsed by default",
    bool(
        activity_row
        and re.search(r"@State\s+(?:private\s+)?var\s+isExpanded\s*=\s*false\b", activity_row)
    ),
    "expected `@State private var isExpanded = false` in ActivityGroupRow",
)
check(
    "activity pill uses DisclosureGroup bound to isExpanded",
    bool(
        activity_row
        and re.search(r"DisclosureGroup\s*\(\s*isExpanded\s*:\s*\$isExpanded\b", activity_row)
    ),
    "expected `DisclosureGroup(isExpanded: $isExpanded)` in ActivityGroupRow",
)
check(
    "expanded activity pill shows individual PartView cards",
    bool(
        activity_row
        and re.search(r"ForEach\s*\(\s*\w+\.items\s*\)", activity_row)
        and re.search(r"PartView\s*\(\s*part\s*:", activity_row)
    ),
    "expected `ForEach(group.items) { PartView(part: ...) }` inside ActivityGroupRow",
)
check(
    "activity pill label uses ActivityGroup title",
    bool(activity_row and re.search(r"Label\s*\(\s*\w+\.title\b", activity_row)),
    "expected `Label(group.title, ...)` in ActivityGroupRow",
)

# 5. MarkdownBlockView, streaming auto-scroll and Composer remain intact.
check(
    "MarkdownBlockView usage preserved",
    bool(
        part_view
        and re.search(r"case\s+\.text\s*\(\s*let\s+\w+\s*,\s*_\s*\)\s*:\s*MarkdownBlockView\s*\(\s*text\s*:", part_view)
    ),
    "expected `case .text(let text, _): MarkdownBlockView(text: text)` in PartView",
)

markdown_definition = path.parent / "MarkdownBlockView.swift"
if markdown_definition.is_file():
    markdown_text = markdown_definition.read_text(encoding="utf-8")
    check(
        "MarkdownBlockView definition intact",
        bool(re.search(r"\bstruct\s+MarkdownBlockView\b", markdown_text)),
        f"expected `struct MarkdownBlockView` in {markdown_definition.name}",
    )
else:
    # Explicit-path runs may point at a copy; ChatView's MarkdownBlockView use above is still required.
    check("MarkdownBlockView definition intact (sibling not present, skipped)", True)

chat_thread = block_for(r"(?m)^\s*(?:private\s+)?struct\s+ChatThread\b", "ChatThread")
check(
    "streaming auto-scroll preserved",
    bool(
        chat_thread
        and re.search(r"@State\s+(?:private\s+)?var\s+scrollPolicy\s*=\s*ChatScroll(?:Policy|Controller)\(\)", chat_thread)
        and re.search(r"ScrollViewReader\s*\{\s*proxy\s+in\b", chat_thread)
        and re.search(r"\.defaultScrollAnchor\s*\(\s*\.bottom\s*,\s*for\s*:\s*\.initialOffset\s*\)", chat_thread)
        and re.search(r"\.scrollPosition\s*\(\s*\$scrollPosition\s*\)", chat_thread)
        and re.search(
            r"\.onChange\s*\(\s*of\s*:\s*session\.streaming\s*\).{0,500}?proxy\.scrollTo\s*\(\s*Self\.bottomAnchorID\s*,\s*anchor\s*:\s*\.bottom\s*\)",
            chat_thread,
            re.S,
        )
        and re.search(
            r"\.onChange\s*\(\s*of\s*:\s*shown\.last\?\.id\s*,\s*initial\s*:\s*true\s*\).{0,500}?proxy\.scrollTo\s*\(\s*Self\.bottomAnchorID\s*,\s*anchor\s*:\s*\.bottom\s*\)",
            chat_thread,
            re.S,
        )
        and re.search(r"\.onScrollGeometryChange\b", chat_thread)
    ),
    "expected scrollPolicy/ScrollViewReader/defaultScrollAnchor/scrollPosition/streaming & initial scrollTo/auto-follow in ChatThread",
)

composer = block_for(r"(?m)^\s*(?:private\s+)?struct\s+Composer\b", "Composer")
check(
    "Composer definition and mount preserved",
    bool(
        composer
        and re.search(r"\bstruct\s+Composer\s*:\s*View\b", composer)
        and chat_thread
        and re.search(r"Composer\s*\(\s*session\s*:\s*session\s*,\s*aiConsentAcknowledged\s*:\s*aiConsentAcknowledged\s*\)", chat_thread)
        and re.search(r"\.safeAreaInset\s*\(\s*edge\s*:\s*\.bottom\s*\)", chat_thread)
    ),
    "expected Composer view and `.safeAreaInset(edge: .bottom) { Composer(...) }`",
)

print()
if failures:
    print(f"check-chatview: {len(failures)} check(s) failed for {path}")
    sys.exit(1)

print(f"check-chatview: all checks passed for {path}")
PY
