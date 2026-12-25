"""
data_store.py

Saves scraped data as plain CSV files. Every run adds new compressed files
and never edits old ones:

  listings/2026-12/2026-12-25T060000Z.csv.gz       listings seen for the first time
  price_changes/2026-12/2026-12-25T060000Z.csv.gz  new prices for known listings
  page_stats/2026-12/2026-12-25T060000Z.csv.gz     how much of each page read was new
  checks/2026-12/2026-12-25T024300Z-0.csv.gz       every check of a followed listing
  sold/2026-12/2026-12-25T024300Z.csv.gz           followed listings that have ended,
  deleted/...  dead/...  unreadable/...            by how they ended (see check_sold.py)

The exception is batches/batch_1.csv to batch_4.csv, which hold the listings
check_sold.py is still following and are rewritten each time it runs, and
stats.json, the summary that stats.py makes for the dashboard.

To analyse the data, read every file in a folder and join on item_id,
which is Vinted's own id (the page is https://www.vinted.co.uk/items/<id>).

What has been saved before is worked out by reading those same files, so
there's no database and no separate state to keep in step.

DATA_DIR says where the files go (default: ./data). If that folder is a
git repo, each run is committed and pushed.
"""

import csv
import gzip
import json
import os
import random
import re
import subprocess
import time
from pathlib import Path

DATA_DIR = Path(os.environ.get("DATA_DIR") or Path(__file__).parent / "data")

LISTING_COLUMNS = ["item_id", "found_at", "search", "brand", "item_type", "title",
                   "size", "condition", "price", "currency"]
PRICE_COLUMNS = ["item_id", "changed_at", "old_price", "new_price"]
PAGE_COLUMNS = ["read_at", "search", "page", "listings", "new", "already_saved",
                "repeated_this_run", "skipped"]
BATCH_COLUMNS = [*LISTING_COLUMNS, "batch", "weeks", "last_price", "last_checked", "next_check"]
ENDED_COLUMNS = [*LISTING_COLUMNS, "result", "ended_on", "final_price", "days_min", "days_max"]
CHECK_COLUMNS = ["item_id", "checked_at", "result", "price"]
ENDINGS = ["sold", "deleted", "dead", "unreadable"]
BATCHES = [1, 2, 3, 4]

ITEM_ID = re.compile(r"/items/(\d+)")


def item_id(url):
    match = ITEM_ID.search(url or "")
    return match[1] if match else None


def read(folder, since=None):
    """Every row in a folder, each with the time its run started as "run"."""
    # File names are timestamps, so sorting them gives oldest first.
    for path in sorted((DATA_DIR / folder).glob("*/*.csv.gz")):
        if since and path.name[:10] < str(since):
            continue
        with gzip.open(path, "rt", newline="", encoding="utf-8") as f:
            run = path.name[:18]
            for row in csv.DictReader(f):
                yield {**row, "run": f"{run[:13]}:{run[13:15]}:{run[15:]}"}


def load_prices():
    """{item_id: latest known price} for every listing saved so far."""
    prices = {row["item_id"]: row["price"] for row in read("listings")}
    for row in read("price_changes"):
        prices[row["item_id"]] = row["new_price"]
    return prices


def load_listings(since):
    """Listings found by runs that started on or after the date given."""
    return list(read("listings", since))


def load_checks(since):
    return list(read("checks", since))


def load_finished_ids():
    return {row["item_id"] for ending in ENDINGS for row in read(ending)}


def _batch_path(number):
    return DATA_DIR / "batches" / f"batch_{number}.csv"


def load_batches():
    rows = []
    for number in BATCHES:
        if _batch_path(number).exists():
            with open(_batch_path(number), newline="", encoding="utf-8") as f:
                rows += [{**row, "batch": int(row["batch"]), "weeks": int(row["weeks"])}
                         for row in csv.DictReader(f)]
    return rows


def _write(folder, started_at, columns, rows, suffix=""):
    if not rows:
        return
    path = DATA_DIR / folder / f"{started_at:%Y-%m}" / f"{started_at:%Y-%m-%dT%H%M%SZ}{suffix}.csv.gz"
    path.parent.mkdir(parents=True, exist_ok=True)
    # Written under another name first, so a crash can't leave half a file
    # that every later run would then fail to read.
    partial = path.with_suffix(".partial")
    with gzip.open(partial, "wt", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=columns)
        writer.writeheader()
        writer.writerows(rows)
    partial.replace(path)


def save_run(started_at, listings, price_changes, page_stats=()):
    """started_at is the run's UTC start time, which names its files."""
    _write("listings", started_at, LISTING_COLUMNS, listings)
    _write("price_changes", started_at, PRICE_COLUMNS, price_changes)
    _write("page_stats", started_at, PAGE_COLUMNS, page_stats)
    if listings or price_changes or page_stats:
        _push(started_at)


def save_checks(started_at, checks, part):
    """part keeps jobs that started in the same second from sharing a file."""
    _write("checks", started_at, CHECK_COLUMNS, checks, suffix=f"-{part}")
    if checks:
        _push(started_at)


def save_batches(started_at, batches, ended):
    """batches is every listing still being followed, and ended those that
    have just left. Ended ones are written first, so a crash in between
    can't lose them."""
    for ending in ENDINGS:
        _write(ending, started_at, ENDED_COLUMNS,
               [row for row in ended if row["result"] == ending])
    _batch_path(1).parent.mkdir(parents=True, exist_ok=True)
    for number in BATCHES:
        # Sorted, so git only has to store the lines that changed.
        rows = sorted((row for row in batches if row["batch"] == number),
                      key=lambda row: int(row["item_id"]))
        with open(_batch_path(number), "w", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(f, fieldnames=BATCH_COLUMNS)
            writer.writeheader()
            writer.writerows(rows)
    _push(started_at)


def save_stats(started_at, stats):
    (DATA_DIR / "stats.json").write_text(json.dumps(stats, ensure_ascii=False), encoding="utf-8")
    _push(started_at)


def _git(*args):
    subprocess.run(["git", "-C", str(DATA_DIR), "-c", "user.name=collector",
                    "-c", "user.email=collector@example.invalid", *args], check=True)


def _push(started_at):
    if not (DATA_DIR / ".git").exists():
        return
    folders = [name for name in ("listings", "price_changes", "page_stats", "checks", *ENDINGS)
               if (DATA_DIR / name).exists()]
    paths = [f"{name}/*.csv.gz" for name in folders]
    if (DATA_DIR / "batches").exists():
        paths.append("batches/*.csv")
    if (DATA_DIR / "stats.json").exists():
        paths.append("stats.json")
    _git("add", "--", *paths)
    # --allow-empty, as an update may have had nothing to change.
    _git("commit", "--quiet", "--allow-empty", "-m", f"{started_at:%Y-%m-%d %H:%M} UTC")
    # Several jobs can finish at the same moment, in which case all but one
    # push is refused and has to pull the others' files first. No two jobs
    # write the same file except stats.json, where "-X theirs" keeps ours.
    for attempt in range(8):
        try:
            _git("pull", "--quiet", "--rebase", "-X", "theirs")
            _git("push", "--quiet")
            return
        except subprocess.CalledProcessError:
            if attempt == 7:
                raise
            time.sleep(random.uniform(2, 15))
