#!/usr/bin/env python3
"""Retain daily PyPI downloads beyond PyPI Stats' rolling history window."""

import json
import sys
import urllib.request
from datetime import date
from pathlib import Path

PACKAGES = ("tokenspeed-mla", "tokenspeed-smg", "tokenspeed-triton", "futuretensor")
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


def main():
    history = json.loads(OUTPUT.read_text()) if OUTPUT.exists() else {}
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


if __name__ == "__main__":
    main()
