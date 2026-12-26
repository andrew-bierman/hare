#!/usr/bin/env python3
"""Automate App Store Connect metadata, screenshot upload, build attachment, and submission for Hare."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

BASE_URL = "https://api.appstoreconnect.apple.com/v1"
BUNDLE_ID = "com.biermancollective.hare"
PRIMARY_CATEGORY = "PRODUCTIVITY"
WHATS_NEW = "Bug fixes, interactive demo mode, and SwiftUI polish for iPhone, iPad, and Mac."


def read_marketing_version() -> str:
    """Resolve MARKETING_VERSION from Hare.xcodeproj/project.pbxproj, or ASC_MARKETING_VERSION."""
    script_path = Path(__file__).resolve()
    pbxproj = script_path.parents[1] / "Hare.xcodeproj" / "project.pbxproj"
    if pbxproj.exists():
        try:
            match = re.search(
                r"""^\s*MARKETING_VERSION\s*=\s*([^;\s]+)\s*;""",
                pbxproj.read_text(encoding="utf-8"),
                flags=re.MULTILINE,
            )
            if match:
                return match.group(1).strip().strip('"').strip("'")
        except OSError:
            pass

    env_version = os.environ.get("ASC_MARKETING_VERSION", "").strip()
    if env_version:
        return env_version

    raise RuntimeError(
        "Unable to determine MARKETING_VERSION from apps/hare-apple/Hare.xcodeproj/project.pbxproj "
        "or ASC_MARKETING_VERSION."
    )


CONTENT_RIGHTS_DECLARATION = "DOES_NOT_USE_THIRD_PARTY_CONTENT"
FREE_PRICE_TERRITORY = "USA"

AGE_RATING_NONE_ENUMS = (
    "alcoholTobaccoOrDrugUseOrReferences",
    "contests",
    "gamblingSimulated",
    "gunsOrOtherWeapons",
    "horrorOrFearThemes",
    "matureOrSuggestiveThemes",
    "medicalOrTreatmentInformation",
    "profanityOrCrudeHumor",
    "sexualContentGraphicAndNudity",
    "sexualContentOrNudity",
    "violenceCartoonOrFantasy",
    "violenceRealistic",
    "violenceRealisticProlongedGraphicOrSadistic",
)

AGE_RATING_FALSE_BOOLEANS = (
    "advertising",
    "ageAssurance",
    "gambling",
    "healthOrWellnessTopics",
    "lootBox",
    "messagingAndChat",
    "parentalControls",
    "socialMedia",
    "unrestrictedWebAccess",
    "userGeneratedContent",
)

REVIEW_CONTACT: dict[str, Any] = {
    "contactFirstName": "Andrew",
    "contactLastName": "Bierman",
    "contactEmail": os.environ.get("ASC_REVIEW_EMAIL", "andrew@biermancollective.com").strip(),
    "demoAccountRequired": False,
}
if os.environ.get("ASC_REVIEW_PHONE", "").strip():
    REVIEW_CONTACT["contactPhone"] = os.environ["ASC_REVIEW_PHONE"].strip()

PLATFORM_CONFIG: dict[str, dict[str, Any]] = {
    "ios": {
        "asc_platform": "IOS",
        "label": "iOS",
        "screenshot_targets": (
            ("iphone-6-9", "APP_IPHONE_67"),
            ("ipad-13", "APP_IPAD_PRO_3GEN_129"),
        ),
    },
    "macos": {
        "asc_platform": "MAC_OS",
        "label": "macOS",
        "screenshot_targets": (
            ("macos", "APP_DESKTOP"),
        ),
    },
}

SUBTITLE = "Build and chat with AI agents"
PRIVACY_URL = "https://hare.biermancollective.com/privacy"
MARKETING_URL = "https://hare.biermancollective.com"
SUPPORT_URL = "https://hare.biermancollective.com/support"
PROMOTIONAL_TEXT = (
    "Design agents as config: pick a template, choose a model, connect tools and MCP, "
    "and talk by chat or voice. Every turn shows its cost."
)
KEYWORDS = "AI agent,builder,agents,chat,voice,MCP,automation,LLM,templates,teams,cost"
DESCRIPTION = """Hare turns an AI agent into a settings page. Pick a template, choose a model from a live catalog, switch on the tools you want, connect remote MCP servers, and start chatting — on iPhone, iPad and Mac.

Agents are config, not code: instructions, model, tools, voice and approval rules live in one versioned definition, and every save is a version you can go back to.

• Templates. Start from an assistant, web researcher, notes keeper, planner, support agent, MCP connector or voice assistant.
• Live model catalog. Models, reasoning effort and prices come from Cloudflare's catalog.
• Chat and voice. Stream replies in chat or talk to an agent in a live voice call.
• Tools and MCP. Built-in web search, web fetch, reminders and history search, plus remote MCP servers with OAuth. Choose per tool whether the agent asks before it runs.
• Sub-agents and background runs. An agent can hand work to other agents in your organization and stream progress back.
• Memory and reminders. Persistent agent memory and reminders that carry across sessions.
• Spend you can see. Per-turn cost in chat, daily caps per agent and per organization, and an append-only ledger behind it.
• Teams. Organizations with Owner, Manager and Member roles, and invite links.

Hare runs on Cloudflare's Agents SDK, so an idle agent costs nothing.

Requires a Hare account for live cloud sync, or tap Try Demo on the Sign In screen to explore sample organizations, agents, and chat locally without an account."""

REVIEW_NOTES = """Thank you for reviewing Hare.

- Interactive Demo Mode (no account required): On the Sign In screen, tap "Try Demo" to enter Interactive Demo Mode immediately without signing in or entering credentials. Demo Mode loads sample organizations, agents, activity, MCP server states, and a sample conversation thread, and lets you chat with a streaming stub agent and browse all tabs and settings. Tap "Exit Demo" in Account to return to the Sign In screen.
- Live hosted service & OAuth: Live sign-in uses Sign in with Apple or GitHub OAuth through https://hare.biermancollective.com via ASWebAuthenticationSession. If App Review also wants to test against the live invite-only service, reply in Resolution Center and we will supply a single-use invite link or allowlist a reviewer GitHub account.
- Public privacy and support pages (no account required):
  1. https://hare.biermancollective.com/privacy
  2. https://hare.biermancollective.com/support (links to https://github.com/andrew-bierman/hare/issues)
- Optional permissions: Microphone permission is requested only when starting a live voice call. Chat, agent settings, and Demo Mode work without it.
- Monetization: Billing and in-app purchases are not part of this build."""


def make_token(key_id: str, issuer_id: str, key_path: Path) -> str:
    import jwt  # Imported lazily so the pure helpers stay testable with the stdlib only.

    now = int(time.time())
    private_key = key_path.read_text(encoding="utf-8")
    payload = {
        "iss": issuer_id,
        "iat": now,
        "exp": now + 900,
        "aud": "appstoreconnect-v1",
    }
    return jwt.encode(payload, private_key, algorithm="ES256", headers={"kid": key_id})


class ASCHttpError(RuntimeError):
    def __init__(self, status: int, method: str, url: str, detail: str) -> None:
        super().__init__(f"ASC {method} {url} -> HTTP {status}: {detail}")
        self.status = status
        self.method = method
        self.url = url
        self.detail = detail


class ASCClient:
    def __init__(self, token: str) -> None:
        self.token = token

    def request(
        self,
        method: str,
        path: str,
        body: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        url = path if path.startswith("http") else f"{BASE_URL}{path}"
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {
            "Authorization": f"Bearer {self.token}",
            "Accept": "application/json",
        }
        if data is not None:
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                raw = resp.read().decode("utf-8")
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as err:
            detail = err.read().decode("utf-8", errors="replace")
            raise ASCHttpError(err.code, method, url, detail) from err


def upload_screenshots(
    client: ASCClient,
    localization_id: str,
    screenshot_dir: Path,
    display_type: str = "APP_IPHONE_67",
) -> None:
    pngs = sorted(screenshot_dir.glob("*.png"))
    if not pngs:
        print(f"No PNGs found in {screenshot_dir}, skipping screenshot upload.")
        return

    sets_resp = client.request(
        "GET",
        f"/appStoreVersionLocalizations/{localization_id}/appScreenshotSets",
    )
    set_id = None
    for item in sets_resp.get("data", []):
        if item.get("attributes", {}).get("screenshotDisplayType") == display_type:
            set_id = item["id"]
            break

    if not set_id:
        created = client.request(
            "POST",
            "/appScreenshotSets",
            {
                "data": {
                    "type": "appScreenshotSets",
                    "attributes": {"screenshotDisplayType": display_type},
                    "relationships": {
                        "appStoreVersionLocalization": {
                            "data": {
                                "type": "appStoreVersionLocalizations",
                                "id": localization_id,
                            }
                        }
                    },
                }
            },
        )
        set_id = created["data"]["id"]
        print(f"Created {display_type} screenshot set: {set_id}")
    else:
        existing = client.request("GET", f"/appScreenshotSets/{set_id}/appScreenshots")
        for shot in existing.get("data", []):
            client.request("DELETE", f"/appScreenshots/{shot['id']}")
        print(f"Cleared {len(existing.get('data', []))} existing screenshots in {set_id}")

    for png in pngs:
        payload_bytes = png.read_bytes()
        md5_hex = hashlib.md5(payload_bytes).hexdigest()
        reserve = client.request(
            "POST",
            "/appScreenshots",
            {
                "data": {
                    "type": "appScreenshots",
                    "attributes": {
                        "fileName": png.name,
                        "fileSize": len(payload_bytes),
                    },
                    "relationships": {
                        "appScreenshotSet": {
                            "data": {"type": "appScreenshotSets", "id": set_id}
                        }
                    },
                }
            },
        )
        shot_id = reserve["data"]["id"]
        for op in reserve["data"]["attributes"]["uploadOperations"]:
            offset = op["offset"]
            length = op["length"]
            chunk = payload_bytes[offset : offset + length]
            headers = {h["name"]: h["value"] for h in op["requestHeaders"]}
            req = urllib.request.Request(
                op["url"], data=chunk, headers=headers, method=op["method"]
            )
            with urllib.request.urlopen(req, timeout=60) as resp:
                if resp.status >= 400:
                    raise RuntimeError(f"Chunk upload failed for {png.name}: {resp.status}")

        client.request(
            "PATCH",
            f"/appScreenshots/{shot_id}",
            {
                "data": {
                    "type": "appScreenshots",
                    "id": shot_id,
                    "attributes": {
                        "sourceFileChecksum": md5_hex,
                        "uploaded": True,
                    },
                }
            },
        )
        print(f"Uploaded screenshot: {png.name} ({len(payload_bytes)} bytes)")


def ensure_content_rights(client: ASCClient, app_resource: dict[str, Any]) -> None:
    """Set contentRightsDeclaration idempotently on the app resource."""
    app_id = app_resource["id"]
    current = (app_resource.get("attributes") or {}).get("contentRightsDeclaration")
    if current == CONTENT_RIGHTS_DECLARATION:
        print(f"contentRightsDeclaration already set to {CONTENT_RIGHTS_DECLARATION}")
        return
    client.request(
        "PATCH",
        f"/apps/{app_id}",
        {
            "data": {
                "type": "apps",
                "id": app_id,
                "attributes": {"contentRightsDeclaration": CONTENT_RIGHTS_DECLARATION},
            }
        },
    )
    print(f"Set contentRightsDeclaration = {CONTENT_RIGHTS_DECLARATION}")


def _is_free_price_point(item: dict[str, Any]) -> bool:
    raw_price = (item.get("attributes") or {}).get("customerPrice")
    if raw_price is None:
        return False
    try:
        return float(raw_price) == 0.0
    except (TypeError, ValueError):
        return False


def ensure_free_pricing(client: ASCClient, app_id: str) -> None:
    """Ensure a $0 USA base-territory appPriceSchedule exists."""
    existing: dict[str, Any] | None = None
    try:
        existing = client.request("GET", f"/apps/{app_id}/appPriceSchedule").get("data")
    except ASCHttpError as err:
        if err.status != 404:
            raise

    if existing:
        schedule_id = existing.get("id") or app_id
        manual_prices: list[dict[str, Any]] = []
        try:
            manual_prices = client.request(
                "GET", f"/appPriceSchedules/{schedule_id}/manualPrices"
            ).get("data", [])
        except ASCHttpError as err:
            if err.status != 404:
                raise
        if manual_prices:
            print(
                f"App price schedule already has {len(manual_prices)} manual price(s) ({schedule_id})"
            )
            return
        print(
            f"App price schedule {schedule_id} has no manual prices; setting Free ($0 {FREE_PRICE_TERRITORY})..."
        )

    next_path: str | None = (
        f"/apps/{app_id}/appPricePoints?filter[territory]={FREE_PRICE_TERRITORY}&limit=20"
    )
    free_point: dict[str, Any] | None = None
    while next_path and not free_point:
        resp = client.request("GET", next_path)
        free_point = next(
            (item for item in resp.get("data", []) if _is_free_price_point(item)),
            None,
        )
        next_path = (resp.get("links") or {}).get("next")

    if not free_point:
        raise RuntimeError(
            f"Unable to locate $0 {FREE_PRICE_TERRITORY} appPricePoint for app {app_id}"
        )

    created = client.request(
        "POST",
        "/appPriceSchedules",
        {
            "data": {
                "type": "appPriceSchedules",
                "relationships": {
                    "app": {"data": {"type": "apps", "id": app_id}},
                    "baseTerritory": {
                        "data": {"type": "territories", "id": FREE_PRICE_TERRITORY}
                    },
                    "manualPrices": {
                        "data": [{"type": "appPrices", "id": "${price-free}"}]
                    },
                },
            },
            "included": [
                {
                    "type": "appPrices",
                    "id": "${price-free}",
                    "attributes": {"startDate": None, "endDate": None},
                    "relationships": {
                        "appPricePoint": {
                            "data": {"type": "appPricePoints", "id": free_point["id"]}
                        }
                    },
                }
            ],
        },
    )
    schedule_id = (created.get("data") or {}).get("id", "unknown")
    print(f"Created Free ($0 {FREE_PRICE_TERRITORY}) appPriceSchedule ({schedule_id})")


def ensure_age_rating_4_plus(client: ASCClient, app_info_id: str) -> None:
    """Set all App Store Connect ageRatingDeclaration fields to 4+ (NONE / False)."""
    decl = client.request("GET", f"/appInfos/{app_info_id}/ageRatingDeclaration").get(
        "data"
    )
    if not decl:
        raise RuntimeError(f"No ageRatingDeclaration returned for appInfo {app_info_id}")

    decl_id = decl["id"]
    current_attrs = decl.get("attributes") or {}
    print(
        f"Inspecting ageRatingDeclaration {decl_id} attributes: {sorted(current_attrs.keys())}"
    )

    desired_attrs: dict[str, Any] = {field: "NONE" for field in AGE_RATING_NONE_ENUMS}
    for field in AGE_RATING_FALSE_BOOLEANS:
        desired_attrs[field] = False

    if all(current_attrs.get(k) == v for k, v in desired_attrs.items()):
        print(f"ageRatingDeclaration already set to 4+ ({decl_id})")
        return

    client.request(
        "PATCH",
        f"/ageRatingDeclarations/{decl_id}",
        {
            "data": {
                "type": "ageRatingDeclarations",
                "id": decl_id,
                "attributes": desired_attrs,
            }
        },
    )
    print(f"Updated ageRatingDeclaration {decl_id} to 4+")


def ensure_review_detail(client: ASCClient, version_id: str) -> None:
    """Create or update App Store Review contact details and review notes."""
    review_attrs = {
        "notes": REVIEW_NOTES,
        **REVIEW_CONTACT,
    }
    review_detail: dict[str, Any] | None = None
    try:
        review_detail = client.request(
            "GET", f"/appStoreVersions/{version_id}/appStoreReviewDetail"
        ).get("data")
    except ASCHttpError as err:
        if err.status != 404:
            raise

    if review_detail:
        current_attrs = review_detail.get("attributes") or {}
        if all(current_attrs.get(k) == v for k, v in review_attrs.items()):
            print(f"appStoreReviewDetail already up to date ({review_detail['id']})")
            return
        client.request(
            "PATCH",
            f"/appStoreReviewDetails/{review_detail['id']}",
            {
                "data": {
                    "type": "appStoreReviewDetails",
                    "id": review_detail["id"],
                    "attributes": review_attrs,
                }
            },
        )
        print(f"Updated appStoreReviewDetail ({review_detail['id']})")
    else:
        created = client.request(
            "POST",
            "/appStoreReviewDetails",
            {
                "data": {
                    "type": "appStoreReviewDetails",
                    "attributes": review_attrs,
                    "relationships": {
                        "appStoreVersion": {
                            "data": {"type": "appStoreVersions", "id": version_id}
                        }
                    },
                }
            },
        )
        created_id = (created.get("data") or {}).get("id", "unknown")
        print(f"Created appStoreReviewDetail ({created_id})")


def upload_all_screenshots(
    client: ASCClient,
    localization_id: str,
    screenshots_root: Path,
    screenshot_targets: tuple[tuple[str, str], ...],
) -> None:
    """Upload framed screenshots for the configured display sets."""
    for subdir, display_type in screenshot_targets:
        target_dir = (
            screenshots_root
            if screenshots_root.name == subdir
            else screenshots_root / subdir
        )
        if not target_dir.is_dir():
            print(f"Screenshot directory {target_dir} not found, skipping {display_type}.")
            continue
        upload_screenshots(client, localization_id, target_dir, display_type=display_type)


def print_status(client: ASCClient, app_id: str) -> None:
    versions = client.request("GET", f"/apps/{app_id}/appStoreVersions").get("data", [])
    print(f"=== appStoreVersions ({len(versions)}) ===")
    for v in versions:
        a = v.get("attributes", {})
        print(f"  {a.get('platform')} {a.get('versionString')} state={a.get('appStoreState')} id={v['id']}")
    drift = version_string_drift(versions)
    if drift:
        print(
            "WARNING: platform versionStrings differ ("
            + ", ".join(f"{platform}={vs}" for platform, vs in sorted(drift.items()))
            + "); the next release should ship one MARKETING_VERSION via hare-apple-testflight.yml platform=both."
        )

    subs = client.request("GET", f"/apps/{app_id}/reviewSubmissions?include=items").get("data", [])
    print(f"=== reviewSubmissions ({len(subs)}) ===")
    for s in subs:
        a = s.get("attributes", {})
        print(f"  {a.get('platform')} state={a.get('state')} submitted={a.get('submittedDate')} id={s['id']}")
        try:
            items = client.request("GET", f"/reviewSubmissions/{s['id']}/items").get("data", [])
            for item in items:
                ia = item.get("attributes", {})
                print(f"    item={item['id']} state={ia.get('state')}")
        except Exception as exc:
            print(f"    items err: {exc}")

    for platform in ("IOS", "MAC_OS"):
        builds = client.request(
            "GET",
            f"/builds?filter[app]={app_id}&filter[preReleaseVersion.platform]={platform}&sort=-uploadedDate&limit=5",
        ).get("data", [])
        print(f"=== builds {platform} ({len(builds)}) ===")
        for b in builds:
            ba = b.get("attributes", {})
            print(f"  build={ba.get('version')} state={ba.get('processingState')} enc={ba.get('usesNonExemptEncryption')} id={b['id']}")

    groups = client.request("GET", f"/apps/{app_id}/betaGroups").get("data", [])
    print(f"=== betaGroups ({len(groups)}) ===")
    for g in groups:
        ga = g.get("attributes", {})
        testers = client.request("GET", f"/betaGroups/{g['id']}/betaTesters").get("data", [])
        print(f"  {ga.get('name')} internal={ga.get('isInternalGroup')} allBuilds={ga.get('hasAccessToAllBuilds')} testers={len(testers)}")


def _numeric_parts(value: str | None) -> tuple[int, ...]:
    """Parse a dotted version like "1.0.15" into (1, 0, 15); non-numeric parts become 0."""
    if not value:
        return ()
    parts: list[int] = []
    for piece in str(value).split("."):
        digits = "".join(ch for ch in piece if ch.isdigit())
        parts.append(int(digits) if digits else 0)
    return tuple(parts)


def select_latest_build(
    builds_resp: dict[str, Any],
) -> tuple[dict[str, Any], str | None] | None:
    """Return (build, marketing_version) for the newest build in a /builds response."""
    builds = builds_resp.get("data", [])
    if not builds:
        return None
    pre_release_versions = {
        item["id"]: item.get("attributes", {}).get("version")
        for item in builds_resp.get("included", [])
        if item.get("type") == "preReleaseVersions"
    }

    def marketing_version(build: dict[str, Any]) -> str | None:
        rel = (build.get("relationships", {}).get("preReleaseVersion", {}) or {}).get("data") or {}
        return pre_release_versions.get(rel.get("id"))

    def sort_key(build: dict[str, Any]) -> tuple[tuple[int, ...], tuple[int, ...], str]:
        attrs = build.get("attributes", {})
        return (
            _numeric_parts(marketing_version(build)),
            _numeric_parts(attrs.get("version")),
            attrs.get("uploadedDate") or "",
        )

    best = max(builds, key=sort_key)
    return best, marketing_version(best)


def select_build_for_version(
    builds_resp: dict[str, Any],
    target_version: str,
) -> tuple[dict[str, Any], str] | None:
    """Return (build, target_version) for the newest build whose marketing version is the target."""
    pre_release_versions = {
        item["id"]: item.get("attributes", {}).get("version")
        for item in builds_resp.get("included", [])
        if item.get("type") == "preReleaseVersions"
    }
    matching = [
        build
        for build in builds_resp.get("data", [])
        if pre_release_versions.get(
            ((build.get("relationships", {}).get("preReleaseVersion", {}) or {}).get("data") or {}).get("id")
        )
        == target_version
    ]
    selected = select_latest_build({"data": matching, "included": builds_resp.get("included", [])})
    if not selected:
        return None
    return selected[0], target_version


def version_string_drift(versions: list[dict[str, Any]]) -> dict[str, str] | None:
    """Return {platform: versionString} of each platform's newest appStoreVersion when they differ."""
    latest: dict[str, str] = {}
    for v in versions:
        attrs = v.get("attributes", {})
        platform = attrs.get("platform")
        version_string = attrs.get("versionString")
        if not platform or not version_string:
            continue
        if platform not in latest or _numeric_parts(version_string) > _numeric_parts(latest[platform]):
            latest[platform] = version_string
    if len(set(latest.values())) > 1:
        return latest
    return None


def process_platform(
    client: ASCClient,
    app_id: str,
    platform_key: str,
    args: argparse.Namespace,
    target_version: str,
) -> int:
    cfg = PLATFORM_CONFIG[platform_key]
    asc_platform: str = cfg["asc_platform"]
    label: str = cfg["label"]
    screenshot_targets: tuple[tuple[str, str], ...] = cfg["screenshot_targets"]

    versions = client.request(
        "GET",
        f"/apps/{app_id}/appStoreVersions?filter[platform]={asc_platform}",
    ).get("data", [])
    editable_states = {"PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED"}
    in_flight_states = {
        "IN_REVIEW",
        "WAITING_FOR_REVIEW",
        "PENDING_DEVELOPER_RELEASE",
        "PROCESSING_FOR_APP_STORE",
    }
    version = next(
        (v for v in versions if v.get("attributes", {}).get("appStoreState") in editable_states),
        None,
    )
    if not version:
        in_flight = next(
            (v for v in versions if v.get("attributes", {}).get("appStoreState") in in_flight_states),
            None,
        )
        if in_flight:
            attrs = in_flight.get("attributes", {})
            print(
                f"Skipping {label}: version {attrs.get('versionString')} is already "
                f"{attrs.get('appStoreState')}."
            )
            return 0

    builds_resp = client.request(
        "GET",
        f"/builds?filter[app]={app_id}&filter[processingState]=VALID&filter[preReleaseVersion.platform]={asc_platform}&include=preReleaseVersion&sort=-uploadedDate&limit=25",
    )
    selected = select_build_for_version(builds_resp, target_version)
    if not selected:
        print(
            f"Error: no VALID {label} build of {target_version} found. Upload a {label} build "
            f"of {target_version} via hare-apple-testflight.yml platform=both, then rerun.",
            file=sys.stderr,
        )
        return 1

    if not version:
        created = client.request(
            "POST",
            "/appStoreVersions",
            {
                "data": {
                    "type": "appStoreVersions",
                    "attributes": {
                        "platform": asc_platform,
                        "versionString": target_version,
                    },
                    "relationships": {
                        "app": {"data": {"type": "apps", "id": app_id}},
                    },
                }
            },
        )
        version = created.get("data")
        print(f"Created {label} appStoreVersion {target_version} ({version['id']})")
    if not version:
        print(f"No editable {label} appStoreVersion found.", file=sys.stderr)
        return 1

    version_id = version["id"]
    print(
        f"Using {label} version {version['attributes'].get('versionString')} "
        f"({version_id}, state={version['attributes'].get('appStoreState')})"
    )

    client.request(
        "PATCH",
        f"/appStoreVersions/{version_id}",
        {
            "data": {
                "type": "appStoreVersions",
                "id": version_id,
                "attributes": {"copyright": "© 2026 Andrew Bierman"},
            }
        },
    )

    v_locs = client.request(
        "GET", f"/appStoreVersions/{version_id}/appStoreVersionLocalizations"
    ).get("data", [])
    en_vloc = next(
        (l for l in v_locs if l.get("attributes", {}).get("locale") == "en-US"),
        v_locs[0] if v_locs else None,
    )
    if not en_vloc:
        print(f"No {label} appStoreVersionLocalization found.", file=sys.stderr)
        return 1

    has_live_version = any(
        v.get("attributes", {}).get("appStoreState") == "READY_FOR_SALE" for v in versions
    )
    loc_attrs: dict[str, Any] = {
        "description": DESCRIPTION,
        "keywords": KEYWORDS,
        "promotionalText": PROMOTIONAL_TEXT,
        "marketingUrl": MARKETING_URL,
        "supportUrl": SUPPORT_URL,
    }
    if has_live_version:
        loc_attrs["whatsNew"] = WHATS_NEW

    client.request(
        "PATCH",
        f"/appStoreVersionLocalizations/{en_vloc['id']}",
        {
            "data": {
                "type": "appStoreVersionLocalizations",
                "id": en_vloc["id"],
                "attributes": loc_attrs,
            }
        },
    )
    print(f"Updated {label} appStoreVersionLocalization metadata")

    ensure_review_detail(client, version_id)

    if args.upload_screenshots:
        upload_all_screenshots(client, en_vloc["id"], args.screenshots_dir, screenshot_targets)
    else:
        print(f"Skipping {label} screenshot upload (pass --upload-screenshots to enable).")

    if selected:
        build, build_marketing_version = selected
        build_id = build["id"]
        print(
            f"Selected {label} build {build_marketing_version} "
            f"({build.get('attributes', {}).get('version')}) id={build_id}"
        )
        if version.get("attributes", {}).get("versionString") != target_version:
            try:
                client.request(
                    "PATCH",
                    f"/appStoreVersions/{version_id}",
                    {
                        "data": {
                            "type": "appStoreVersions",
                            "id": version_id,
                            "attributes": {"versionString": target_version},
                        }
                    },
                )
                print(f"Synced {label} versionString -> {target_version}")
            except ASCHttpError as exc:
                print(f"Note syncing {label} versionString to {target_version}: {exc}")

        if build.get("attributes", {}).get("usesNonExemptEncryption") is None:
            try:
                client.request(
                    "PATCH",
                    f"/builds/{build_id}",
                    {
                        "data": {
                            "type": "builds",
                            "id": build_id,
                            "attributes": {"usesNonExemptEncryption": False},
                        }
                    },
                )
            except Exception as exc:
                print(f"Note setting usesNonExemptEncryption: {exc}")

        current_build_id: str | None = None
        try:
            current_build = client.request("GET", f"/appStoreVersions/{version_id}/build").get("data")
            if current_build:
                current_build_id = current_build.get("id")
        except ASCHttpError as exc:
            if exc.status != 404:
                raise

        if current_build_id == build_id:
            print(f"{label} build {build['attributes'].get('version')} ({build_id}) already attached")
        else:
            client.request(
                "PATCH",
                f"/appStoreVersions/{version_id}/relationships/build",
                {"data": {"type": "builds", "id": build_id}},
            )
            print(f"Attached {label} build {build['attributes'].get('version')} ({build_id})")

    if args.submit:
        try:
            existing_subs = client.request(
                "GET",
                f"/apps/{app_id}/reviewSubmissions?filter[platform]={asc_platform}",
            ).get("data", [])
            for old_sub in existing_subs:
                old_state = old_sub.get("attributes", {}).get("state")
                if old_state in {"READY_FOR_REVIEW", "UNRESOLVED_ISSUES"}:
                    try:
                        client.request(
                            "PATCH",
                            f"/reviewSubmissions/{old_sub['id']}",
                            {
                                "data": {
                                    "type": "reviewSubmissions",
                                    "id": old_sub["id"],
                                    "attributes": {"canceled": True},
                                }
                            },
                        )
                        print(f"Cleared stale {label} reviewSubmission draft {old_sub['id']} ({old_state})")
                    except ASCHttpError as exc:
                        if exc.status not in (409, 422):
                            raise
                        print(f"Note clearing stale {label} reviewSubmission {old_sub['id']}: {exc}")

            sub = client.request(
                "POST",
                "/reviewSubmissions",
                {
                    "data": {
                        "type": "reviewSubmissions",
                        "attributes": {"platform": asc_platform},
                        "relationships": {
                            "app": {"data": {"type": "apps", "id": app_id}}
                        },
                    }
                },
            )
            sub_id = sub["data"]["id"]
            client.request(
                "POST",
                "/reviewSubmissionItems",
                {
                    "data": {
                        "type": "reviewSubmissionItems",
                        "relationships": {
                            "reviewSubmission": {
                                "data": {"type": "reviewSubmissions", "id": sub_id}
                            },
                            "appStoreVersion": {
                                "data": {"type": "appStoreVersions", "id": version_id}
                            },
                        },
                    }
                },
            )
            client.request(
                "PATCH",
                f"/reviewSubmissions/{sub_id}",
                {
                    "data": {
                        "type": "reviewSubmissions",
                        "id": sub_id,
                        "attributes": {"submitted": True},
                    }
                },
            )
            print(f"Submitted {label} version {version_id} for App Store Review (submission {sub_id})!")
        except RuntimeError as exc:
            print(f"App Store Connect {label} review submission blocked: {exc}")
            raise

    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--platforms",
        choices=["ios", "macos", "both"],
        default="ios",
        help="Target App Store Connect platform(s): ios, macos, or both (default: ios)",
    )
    parser.add_argument("--status-only", action="store_true", help="Inspect ASC state without mutating")
    parser.add_argument("--submit", action="store_true", help="Submit version for App Review")
    parser.add_argument(
        "--upload-screenshots",
        action="store_true",
        help="Upload framed screenshots for the selected platform(s)",
    )
    parser.add_argument(
        "--screenshots-dir",
        type=Path,
        default=Path("docs/app-store/screenshots"),
    )
    args = parser.parse_args()

    key_id = os.environ["APP_STORE_CONNECT_API_KEY_ID"]
    issuer_id = os.environ["APP_STORE_CONNECT_ISSUER_ID"]
    key_path = Path(os.environ["ASC_KEY_PATH"])

    token = make_token(key_id, issuer_id, key_path)
    client = ASCClient(token)

    apps = client.request("GET", f"/apps?filter[bundleId]={urllib.parse.quote(BUNDLE_ID)}")
    if not apps.get("data"):
        print(f"App {BUNDLE_ID} not found in App Store Connect.", file=sys.stderr)
        return 1
    app_resource = apps["data"][0]
    app_id = app_resource["id"]
    print(f"Found app {BUNDLE_ID}: {app_id}")

    if args.status_only:
        print_status(client, app_id)
        return 0

    ensure_content_rights(client, app_resource)
    ensure_free_pricing(client, app_id)

    app_infos = client.request("GET", f"/apps/{app_id}/appInfos").get("data", [])
    editable_app_info_states = {
        "PREPARE_FOR_SUBMISSION",
        "DEVELOPER_REJECTED",
        "REJECTED",
        "METADATA_REJECTED",
    }
    editable_app_info = next(
        (
            info
            for info in app_infos
            if info.get("attributes", {}).get("appStoreState") in editable_app_info_states
        ),
        None,
    )
    if editable_app_info:
        app_info_id = editable_app_info["id"]
        try:
            client.request(
                "PATCH",
                f"/appInfos/{app_info_id}",
                {
                    "data": {
                        "type": "appInfos",
                        "id": app_info_id,
                        "relationships": {
                            "primaryCategory": {
                                "data": {"type": "appCategories", "id": PRIMARY_CATEGORY}
                            }
                        },
                    }
                },
            )
            print(f"Set primaryCategory = {PRIMARY_CATEGORY}")
        except Exception as exc:
            print(f"Warning setting primaryCategory: {exc}")

        locs = client.request("GET", f"/appInfos/{app_info_id}/appInfoLocalizations").get(
            "data", []
        )
        en_loc = next(
            (l for l in locs if l.get("attributes", {}).get("locale") == "en-US"),
            locs[0] if locs else None,
        )
        if en_loc:
            try:
                client.request(
                    "PATCH",
                    f"/appInfoLocalizations/{en_loc['id']}",
                    {
                        "data": {
                            "type": "appInfoLocalizations",
                            "id": en_loc["id"],
                            "attributes": {
                                "subtitle": SUBTITLE,
                                "privacyPolicyUrl": PRIVACY_URL,
                            },
                        }
                    },
                )
                print("Updated AppInfo localization (subtitle + privacyPolicyUrl)")
            except ASCHttpError as exc:
                if exc.status != 409:
                    raise
                print(f"Skipping AppInfo localization update (locked in current state): {exc}")

        ensure_age_rating_4_plus(client, app_info_id)
    elif app_infos:
        print(
            "Skipping AppInfo update (no editable appInfo; current states: "
            + ", ".join(
                str(info.get("attributes", {}).get("appStoreState")) for info in app_infos
            )
            + ")"
        )

    target_version = read_marketing_version()
    print(f"Target marketing version for all platforms: {target_version}")
    selected_platforms = ("ios", "macos") if args.platforms == "both" else (args.platforms,)
    for platform_key in selected_platforms:
        rc = process_platform(client, app_id, platform_key, args, target_version)
        if rc != 0:
            return rc

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
