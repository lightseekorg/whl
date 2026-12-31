#!/usr/bin/env python3
"""Collect GitHub Release download counts for the lightseekorg/whl wheel index."""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import pathlib
import re
import sys
import urllib.error
import urllib.request
from collections import defaultdict

REPO = "lightseekorg/whl"
API_URL = f"https://api.github.com/repos/{REPO}/releases"
EXCLUDED_PACKAGES = {
    "smg",
    "smg-grpc-proto",
    "smg-grpc-servicer",
    "tokenspeed-fa4",
    "tokenspeed-futuretensor",
    "tokenspeed-quack",
    "tokenspeed-scheduler",
    "tokenspeed-triton-kernels",
}
PLATFORM_LABELS = {
    "cu129": "CUDA 12.9",
    "cu130": "CUDA 13.0",
    "cu134": "CUDA 13.4",
    "cu135": "CUDA 13.5",
    "rocm7.2": "ROCm 7.2",
    "universal": "Universal",
    "unknown": "Unknown",
}
# Native wheels can depend on Python and the OS while serving every GPU backend.
UNIVERSAL_PACKAGES = {
    "smg",
    "tokenspeed-engine",
    "tokenspeed-scheduler",
    "tokenspeed-futuretensor",
    "futuretensor",
}
ROCM_PACKAGES = {
    "tokenspeed-kernel-amd",
    "tokenspeed-iris",
    "tokenspeed-tritonblas",
}
INDEX_ROOTS = (
    "cu129", "cu130", "cu134", "nightly", "nightly/cu130", "nightly/rocm7.2", "rocm7.2", "universal",
    "archive/cu130", "archive/cu134", "archive/rocm7.2", "archive/universal",
)


def fetch_releases(token: str | None) -> list[dict]:
    releases: list[dict] = []
    page = 1
    while True:
        url = f"{API_URL}?per_page=100&page={page}"
        headers = {
            "Accept": "application/vnd.github+json",
            "User-Agent": "lightseek-whl-stats",
            "X-GitHub-Api-Version": "2022-11-28",
        }
        if token:
            headers["Authorization"] = f"Bearer {token}"
        request = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                batch = json.load(response)
        except urllib.error.HTTPError as error:
            message = error.read().decode("utf-8", "replace")
            raise SystemExit(f"GitHub API request failed ({error.code}): {message}") from error
        if not isinstance(batch, list):
            raise SystemExit(f"Unexpected GitHub API response: {type(batch).__name__}")
        releases.extend(batch)
        if len(batch) < 100:
            return releases
        page += 1


def package_from_asset(name: str) -> str | None:
    base = name
    for suffix in (".whl", ".tar.gz"):
        if base.endswith(suffix):
            base = base[: -len(suffix)]
            break
    else:
        return None
    parts = base.split("-")
    for index in range(1, len(parts)):
        if parts[index] and parts[index][0].isdigit():
            return "-".join(parts[:index]).replace("_", "-")
    return base.replace("_", "-")


def platform_for(tag: str, package: str, assets: list[dict]) -> str:
    match = re.search(r"-(cu\d{2,3})(?:$|-)", tag)
    if match:
        return match.group(1)
    if re.search(r"(?:^|-)rocm(?:[\d.]*)?(?:$|-)", tag, re.IGNORECASE) or "rocm7" in tag.lower():
        return "rocm7.2"
    if package in ROCM_PACKAGES:
        return "rocm7.2"
    if package in UNIVERSAL_PACKAGES:
        return "universal"
    # Classify each package within the release. Source archives carry no wheel tags.
    wheels = [asset["name"] for asset in assets if asset["name"].endswith(".whl")]
    if wheels and all(name.endswith("-none-any.whl") for name in wheels):
        return "universal"
    return "unknown"


def age_bucket(published: dt.datetime, now: dt.datetime) -> str:
    days = max(0, (now - published).days)
    if days <= 30:
        return "0-30"
    if days <= 90:
        return "31-90"
    if days <= 180:
        return "91-180"
    return "181+"


def scan_indexed_roots(repo_root: pathlib.Path) -> dict[str, list[str]]:
    """Return package -> index roots that currently expose at least one wheel."""
    indexed: dict[str, list[str]] = defaultdict(list)

    def add_link_target(requested_root: str, target: pathlib.Path, label: str) -> None:
        page = target / "index.html"
        if not page.is_file():
            return
        text = page.read_text(encoding="utf-8", errors="replace")
        if ".whl" in text or ".tar.gz" in text:
            package = label.replace("_", "-")
            if requested_root not in indexed[package]:
                indexed[package].append(requested_root)

    for root_name in INDEX_ROOTS:
        root_dir = repo_root / root_name
        index_page = root_dir / "index.html"
        if not index_page.is_file():
            continue
        text = index_page.read_text(encoding="utf-8", errors="replace")
        for link in sorted(set(re.findall(r'href="([^"/]+)/"', text))):
            add_link_target(root_name, root_dir / link, link)

    engine_dir = repo_root / "tokenspeed-engine"
    if (engine_dir / "index.html").is_file():
        text = (engine_dir / "index.html").read_text(encoding="utf-8", errors="replace")
        if ".whl" in text:
            indexed["tokenspeed-engine"].append("tokenspeed-engine")
    return dict(indexed)


def build(repo_root: pathlib.Path, token: str | None) -> tuple[dict, list[dict]]:
    now = dt.datetime.now(dt.timezone.utc)
    releases_raw = fetch_releases(token)
    indexed = scan_indexed_roots(repo_root)

    packages: dict[str, dict] = {}
    platform_totals: dict[str, dict] = defaultdict(lambda: {"downloads": 0, "assets": 0, "releases": 0})
    platform_release_tags: dict[str, set[str]] = defaultdict(set)
    age_totals = {"0-30": 0, "31-90": 0, "91-180": 0, "181+": 0}
    total_downloads = 0
    total_assets = 0
    published_at: dict[str, dt.datetime] = {}

    for release in releases_raw:
        # A write-scoped token also lists drafts, which must not reach the public snapshot.
        if release.get("draft") or not release.get("published_at"):
            continue
        by_package: dict[str, list[dict]] = defaultdict(list)
        for asset in release.get("assets", []):
            if not asset.get("name", "").endswith((".whl", ".tar.gz")):
                continue
            package = package_from_asset(asset["name"])
            if package and package not in EXCLUDED_PACKAGES:
                by_package[package].append(asset)
        if not by_package:
            continue

        published = dt.datetime.fromisoformat(release["published_at"].replace("Z", "+00:00"))
        published_at[release["tag_name"]] = published
        date = published.date().isoformat()
        bucket = age_bucket(published, now)

        for package, assets in by_package.items():
            downloads = sum(int(asset.get("download_count", 0)) for asset in assets)
            platform = platform_for(release["tag_name"], package, assets)

            entry = {
                "tag": release["tag_name"],
                "date": date,
                "platform": platform,
                "age": bucket,
                "downloads": downloads,
                "assets": len(assets),
                "url": release.get("html_url", ""),
            }

            pkg = packages.setdefault(
                package,
                {
                    "name": package,
                    "downloads": 0,
                    "assets": 0,
                    "releases": 0,
                    "latest_date": "",
                    "latest_tag": "",
                    "platforms": {},
                    "age_buckets": {"0-30": 0, "31-90": 0, "91-180": 0, "181+": 0},
                    "indexed_in": indexed.get(package, []),
                    "release_list": [],
                },
            )
            pkg["downloads"] += downloads
            pkg["assets"] += len(assets)
            pkg["releases"] += 1
            pkg_platform = pkg["platforms"].setdefault(platform, {"downloads": 0, "assets": 0, "releases": 0})
            pkg_platform["downloads"] += downloads
            pkg_platform["assets"] += len(assets)
            pkg_platform["releases"] += 1
            pkg["age_buckets"][bucket] += downloads
            pkg["release_list"].append(entry)

            platform_totals[platform]["downloads"] += downloads
            platform_totals[platform]["assets"] += len(assets)
            platform_release_tags[platform].add(release["tag_name"])
            age_totals[bucket] += downloads
            total_downloads += downloads
            total_assets += len(assets)

    for platform, tags in platform_release_tags.items():
        platform_totals[platform]["releases"] = len(tags)
    for pkg in packages.values():
        pkg["release_list"].sort(key=lambda item: (published_at[item["tag"]], item["tag"]), reverse=True)
        pkg["latest_date"] = pkg["release_list"][0]["date"]
        pkg["latest_tag"] = pkg["release_list"][0]["tag"]
        pkg["indexed"] = bool(pkg["indexed_in"])

    latest = {
        "generated_at": now.replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "repo": REPO,
        "platform_labels": PLATFORM_LABELS,
        "age_buckets": ["0-30", "31-90", "91-180", "181+"],
        "totals": {
            "downloads": total_downloads,
            "assets": total_assets,
            "releases": len(published_at),
            "packages": len(packages),
            "platforms": len(platform_totals),
        },
        "platforms": dict(sorted(platform_totals.items(), key=lambda item: item[1]["downloads"], reverse=True)),
        "age_buckets_totals": age_totals,
        "packages": sorted(packages.values(), key=lambda item: (-item["downloads"], item["name"])),
    }

    snapshot = {
        "date": now.date().isoformat(),
        "captured_at": latest["generated_at"],
        "total": total_downloads,
        "platforms": {name: values["downloads"] for name, values in platform_totals.items()},
        "packages": {name: pkg["downloads"] for name, pkg in sorted(packages.items())},
        "package_platforms": {
            name: {
                platform: values["downloads"]
                for platform, values in pkg["platforms"].items()
            }
            for name, pkg in sorted(packages.items())
        },
    }
    return latest, [snapshot]


def update_history(path: pathlib.Path, snapshots: list[dict]) -> list[dict]:
    history: list[dict] = []
    if path.is_file():
        try:
            history = json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as error:
            raise SystemExit(f"Invalid history JSON at {path}: {error}") from error
        if not isinstance(history, list):
            raise SystemExit(f"History at {path} must be a JSON list")
    for snapshot in snapshots:
        if history and history[-1].get("date") == snapshot["date"]:
            history[-1] = snapshot
        else:
            history.append(snapshot)
    history.sort(key=lambda item: item["date"])
    return history


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo-root", default=str(pathlib.Path(__file__).resolve().parent.parent))
    parser.add_argument("--output-dir", default=None, help="Output directory (default: stats/data under repo root)")
    parser.add_argument("--input-file", default=None, help="Read cached release JSON instead of calling the API")
    args = parser.parse_args()

    repo_root = pathlib.Path(args.repo_root).resolve()
    output_dir = pathlib.Path(args.output_dir) if args.output_dir else repo_root / "stats" / "data"
    output_dir.mkdir(parents=True, exist_ok=True)

    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if args.input_file:
        releases_raw = json.loads(pathlib.Path(args.input_file).read_text(encoding="utf-8"))
        # Preserve the same API shape by feeding cached releases through the aggregator.
        original_fetch = fetch_releases
        globals()["fetch_releases"] = lambda _token: releases_raw
        try:
            latest, snapshots = build(repo_root, token)
        finally:
            globals()["fetch_releases"] = original_fetch
    else:
        latest, snapshots = build(repo_root, token)

    history_path = output_dir / "history.json"
    history = update_history(history_path, snapshots)
    (output_dir / "latest.json").write_text(
        json.dumps(latest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    history_path.write_text(json.dumps(history, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    totals = latest["totals"]
    print(
        f"Wrote {output_dir / 'latest.json'}: {totals['packages']} packages, "
        f"{totals['releases']} releases, {totals['assets']} assets, {totals['downloads']} downloads"
    )
    print(f"History snapshots: {len(history)} ({history[0]['date']}..{history[-1]['date']})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
