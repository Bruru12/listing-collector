"""
data_store.py

Saves scraped data as plain compressed CSV files. Every run adds new files
and never edits old ones:

  listings/2026-12/2026-12-25T060000Z.csv.gz       listings seen for the first time
  price_changes/2026-12/2026-12-25T060000Z.csv.gz  new prices for known listings

To analyse the data, read every file in a folder and join on item_id,
which is Vinted's own id (the page is https://www.vinted.co.uk/items/<id>).

What has been saved before is worked out by reading those same files, so
there's no database and no separate state to keep in step.

DATA_DIR says where the files go (default: ./data). If that folder is a
git repo, each run is committed and pushed.
"""

import csv
import gzip
import os
import re
import subprocess
from pathlib import Path

DATA_DIR = Path(os.environ.get("DATA_DIR") or Path(__file__).parent / "data")

LISTING_COLUMNS = ["item_id", "found_at", "search", "brand", "item_type", "title",
                   "size", "condition", "price", "currency"]
PRICE_COLUMNS = ["item_id", "changed_at", "old_price", "new_price"]

ITEM_ID = re.compile(r"/items/(\d+)")


def item_id(url):
    match = ITEM_ID.search(url or "")
    return match[1] if match else None


def _read(folder):
    # File names are timestamps, so sorting them gives oldest first.
    for path in sorted((DATA_DIR / folder).glob("*/*.csv.gz")):
        with gzip.open(path, "rt", newline="", encoding="utf-8") as f:
            yield from csv.DictReader(f)


def load_prices():
    """{item_id: latest known price} for every listing saved so far."""
    prices = {row["item_id"]: row["price"] for row in _read("listings")}
    for row in _read("price_changes"):
        prices[row["item_id"]] = row["new_price"]
    return prices


def _write(folder, started_at, columns, rows):
    if not rows:
        return
    path = DATA_DIR / folder / f"{started_at:%Y-%m}" / f"{started_at:%Y-%m-%dT%H%M%SZ}.csv.gz"
    path.parent.mkdir(parents=True, exist_ok=True)
    # Written under another name first, so a crash can't leave half a file
    # that every later run would then fail to read.
    partial = path.with_suffix(".partial")
    with gzip.open(partial, "wt", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=columns)
        writer.writeheader()
        writer.writerows(rows)
    partial.replace(path)


def save_run(started_at, listings, price_changes):
    """started_at is the run's UTC start time, which names its files."""
    _write("listings", started_at, LISTING_COLUMNS, listings)
    _write("price_changes", started_at, PRICE_COLUMNS, price_changes)
    if (listings or price_changes) and (DATA_DIR / ".git").exists():
        _push(f"{started_at:%Y-%m-%d %H:%M} UTC")


def _git(*args):
    subprocess.run(["git", "-C", str(DATA_DIR), "-c", "user.name=collector",
                    "-c", "user.email=collector@example.invalid", *args], check=True)


def _push(message):
    folders = [name for name in ("listings", "price_changes") if (DATA_DIR / name).exists()]
    _git("add", "--", *(f"{name}/*.csv.gz" for name in folders))
    _git("commit", "--quiet", "-m", message)
    # If an earlier push failed, its commit is still here and goes up now.
    _git("pull", "--quiet", "--rebase")
    _git("push", "--quiet")
