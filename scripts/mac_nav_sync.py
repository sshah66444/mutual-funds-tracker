#!/usr/bin/env python3
"""LaunchAgent entry point: full MUFAP + PSX + verified AMC sync with automatic catch-up."""
from collections import Counter
import argparse
import fcntl
import json
import subprocess
import sys
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
STATE = ROOT / ".mac-sync"
DATA = [
    "data/mufap_data.json",
    "data/nav_archive.json",
    "data/psx_index.json",
    "data/psx_performers.json",
    "data/psx_prices.json",
]
TARGET_FUNDS = {"Al Ameen Shariah Stock Fund", "Alhamra Islamic Stock Fund"}


def run(*args):
    subprocess.run(args, cwd=ROOT, check=True)


def parse_date_any(value: str) -> date | None:
    if not value or value == "N/A":
        return None
    cleaned = " ".join(str(value).replace(",", " ").split())
    for fmt in ("%b %d %Y", "%Y-%m-%d", "%d-%b-%Y", "%d %b %Y"):
        try:
            return datetime.strptime(cleaned, fmt).date()
        except ValueError:
            continue
    return None


def latest_expected_trading_day(now: datetime) -> date:
    d = now.date()
    if d.weekday() == 5:  # Saturday -> Friday
        return d - timedelta(days=1)
    if d.weekday() == 6:  # Sunday -> Friday
        return d - timedelta(days=2)
    if now.hour < 19:
        # Before evening NAV publication: expect previous weekday
        return d - timedelta(days=3 if d.weekday() == 0 else 1)
    return d


def is_fully_caught_up(expected_day: date) -> bool:
    try:
        funds = json.loads((ROOT / "data/mufap_data.json").read_text(encoding="utf-8"))
        psx = json.loads((ROOT / "data/psx_index.json").read_text(encoding="utf-8"))
    except Exception:
        return False

    # 1. Check majority MUFAP validity_date
    fund_dates = [parse_date_any(f.get("validity_date", "")) for f in funds]
    fund_dates = [d for d in fund_dates if d is not None]
    if not fund_dates:
        return False
    dominant_mufap_date = Counter(fund_dates).most_common(1)[0][0]
    if dominant_mufap_date < expected_day:
        return False

    # 2. Check target Shariah stock funds
    target_dates = [
        parse_date_any(f.get("validity_date", ""))
        for f in funds
        if f.get("fund_name") in TARGET_FUNDS
    ]
    if len(target_dates) < 2 or any(d is None or d < expected_day for d in target_dates):
        return False

    # 3. Check PSX KSE-100 latest date
    history = psx.get("history") or []
    latest_psx_date = parse_date_any(history[0].get("date", "")) if history else None
    if latest_psx_date is None or latest_psx_date < expected_day:
        return False

    return True


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--force", action="store_true", help="run now regardless of schedule/markers")
    args = parser.parse_args()

    now = datetime.now(ZoneInfo("Asia/Karachi"))
    expected_day = latest_expected_trading_day(now)
    in_evening_window = now.weekday() < 5 and 19 <= now.hour <= 23

    STATE.mkdir(exist_ok=True)
    with (STATE / "lock").open("w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return 0

        if not args.force:
            if is_fully_caught_up(expected_day):
                return 0
            if in_evening_window:
                slot = f"{now.date()}-{'early' if now.hour < 21 else 'late'}"
            else:
                # Automatic catch-up when Mac wakes up after a missed evening sync (max once per 2 hours)
                slot = f"catchup-{now.date()}-h{now.hour // 2}"
            marker = STATE / slot
            if marker.exists():
                return 0
        else:
            marker = None

        print(f"Starting full MUFAP + PSX + AMC sync at {now.isoformat()} (target trading day: {expected_day})", flush=True)

        dirty = subprocess.check_output(["git", "status", "--porcelain", "--untracked-files=no"], cwd=ROOT, text=True)
        if dirty.strip():
            raise RuntimeError("Tracked local changes exist; refusing unattended publication")

        run("git", "pull", "--ff-only", "origin", "main")

        collector_rc = subprocess.run(
            [sys.executable, "mufap_data_collector.py", "--no-push"],
            cwd=ROOT,
        ).returncode
        if collector_rc != 0:
            print(f"Warning: mufap_data_collector.py exited with {collector_rc}; continuing with direct AMC verifier.", flush=True)

        nav_rc = subprocess.run(
            [sys.executable, "scripts/update_nav_feeds.py"],
            cwd=ROOT,
        ).returncode
        if nav_rc != 0:
            print(f"Warning: update_nav_feeds.py exited with {nav_rc}.", flush=True)

        if collector_rc != 0 and nav_rc != 0:
            raise RuntimeError("Both full MUFAP collector and direct AMC updater failed")

        existing_data = [p for p in DATA if (ROOT / p).exists()]
        changed = subprocess.run(["git", "diff", "--quiet", "--", *existing_data], cwd=ROOT).returncode
        if changed == 1:
            run("git", "add", "--", *existing_data)
            run(
                "git",
                "-c",
                "user.name=PSX NAV Sync",
                "-c",
                "user.email=psx-nav-sync@localhost",
                "commit",
                "-m",
                "data: full MUFAP & PSX sync from Mac",
            )
        elif changed != 0:
            raise RuntimeError("Could not check data changes")

        # Also retries any earlier commit whose push was interrupted when offline.
        run("git", "push", "origin", "main")

        if marker is not None:
            if is_fully_caught_up(expected_day) or not in_evening_window:
                marker.touch()
            else:
                print("Some feeds are not yet published for today; later hourly checks will retry.", flush=True)

        print("Full data sync finished.", flush=True)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        print(f"Mac NAV sync failed safely: {error}", file=sys.stderr, flush=True)
        raise SystemExit(1)
