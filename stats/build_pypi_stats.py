#!/usr/bin/env python3
"""Retain daily PyPI downloads beyond PyPI Stats' rolling history window."""

import json
import sys
import urllib.parse
import urllib.request
from collections import Counter
from datetime import date, timedelta
from pathlib import Path

PACKAGES = ("tokenspeed-mla", "tokenspeed-smg", "tokenspeed-triton")
OUTPUT = Path(__file__).parent / "data" / "pypi.json"


def daily_counts(package):
    url = f"https://pypistats.org/api/packages/{package}/overall?mirrors=false"
    request = urllib.request.Request(url, headers={"User-Agent": "lightseek-whl-stats"})
    with urllib.request.urlopen(request, timeout=30) as response:
        payload = json.load(response)
    if payload["package"] != package or not payload["data"]:
        raise ValueError(f"Unexpected response for {package}")
    counts = {}
    for row in payload["data"]:
        count = row["downloads"]
        if row["category"] != "without_mirrors" or type(count) is not int or count < 0:
            raise ValueError(f"Invalid download record for {package}")
        counts[date.fromisoformat(row["date"]).isoformat()] = count
    return counts


def version_counts(history):
    # ClickPy's public table represents missing installer names as empty strings.
    # Exclude these and the same known mirrors as PyPI Stats.
    query = f"""
        SELECT project, date, version, sum(count)
        FROM pypi.pypi_downloads_per_day_by_version_by_installer_by_type
        WHERE project IN {PACKAGES}
          AND installer NOT IN ('', 'bandersnatch', 'z3c.pypimirror', 'Artifactory', 'devpi')
        GROUP BY project, date, version
        FORMAT JSONCompactEachRow
    """
    params = urllib.parse.urlencode({"user": "demo", "query": query})
    daily = {name: {} for name in PACKAGES}
    with urllib.request.urlopen(f"https://sql-clickhouse.clickhouse.com/?{params}", timeout=60) as response:
        for line in response:
            name, day, version, count = json.loads(line)
            if day in history[name] and int(count) > 0:
                daily[name].setdefault(day, {})[version] = int(count)

    # Align each window with the existing daily charts, even when ClickPy lags.
    latest = date.fromisoformat(max(max(days) for days in history.values()))
    result = {}
    for name, days in daily.items():
        if not days:
            raise ValueError(f"No version data for {name}")
        result[name] = {}
        for length in (30, 60, 120, None):
            start = (latest - timedelta(days=length - 1)).isoformat() if length else ""
            dates = [day for day in days if day >= start]
            if not dates:
                continue
            totals = Counter()
            for day in dates:
                totals.update(days[day])
            result[name][f"{length}d" if length else "all"] = {
                "first": min(dates),
                "last": max(dates),
                "versions": dict(sorted(totals.items())),
            }
    return result


def main():
    history = json.loads(OUTPUT.read_text()) if OUTPUT.exists() else {}
    history = {name: history[name] for name in PACKAGES if name in history}
    for package in PACKAGES:
        try:
            days = daily_counts(package)
        except (OSError, ValueError, KeyError, TypeError) as error:
            print(f"Skipping {package}: {error}", file=sys.stderr)
            continue
        # The source can revise previously reported counts.
        history.setdefault(package, {}).update(days)
        history[package] = dict(sorted(history[package].items()))
    OUTPUT.write_text(json.dumps(history, indent=2) + "\n")

    # Publish only complete responses. The previous snapshot survives a failed query.
    versions = version_counts(history)
    OUTPUT.with_name("pypi-versions.json").write_text(json.dumps(versions, indent=2) + "\n")


if __name__ == "__main__":
    main()
