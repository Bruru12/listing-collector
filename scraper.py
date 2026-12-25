"""
scraper.py

Reads the searches in categories.json, newest listings first, and saves
what's new since the last run (see data_store.py). Listings that
item_filter.py turns down are not saved.

A listing already saved is only recorded again when its price changes.

Run it with:  python scraper.py
"""

import json
import random
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from playwright.sync_api import sync_playwright

import data_store
import item_filter

ROOT = Path(__file__).parent
CONFIG_PATH = ROOT / "categories.json"
EXTRACT_JS_PATH = ROOT / "extract.js"

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
)


def load_config():
    with open(CONFIG_PATH, "r", encoding="utf-8") as f:
        return json.load(f)


def load_extract_script():
    with open(EXTRACT_JS_PATH, "r", encoding="utf-8") as f:
        return f.read()


def build_url(base_url, path, page_number, order=None):
    """order is Vinted's own sort parameter (e.g. "newest_first"). Left
    out, Vinted falls back to its default ordering, which isn't by date."""
    params = []
    if order:
        params.append(f"order={order}")
    if page_number > 1:
        params.append(f"page={page_number}")
    if not params:
        return f"{base_url}{path}"
    separator = "&" if "?" in path else "?"
    return f"{base_url}{path}{separator}{'&'.join(params)}"


def parse_price(value):
    """Best-effort numeric parse so price comparisons aren't string-based
    (avoids false "changes" from formatting differences like '25' vs '25.0')."""
    try:
        return float(str(value).replace(",", "").strip())
    except (ValueError, TypeError):
        return None


class Run:
    """Sorts scraped listings into new ones, price changes and skips."""

    def __init__(self, known_prices, filter_config):
        self.known_prices = known_prices
        self.filter_config = filter_config
        self.new = []
        self.price_changes = []
        self.counts = Counter()

    def add(self, listing, category, now):
        item_id = data_store.item_id(listing.get("url"))
        if item_id is None:
            self.counts["no id"] += 1
            return
        item_filter.fill_brand_from_title(listing)
        price = listing.get("price", "")

        if item_id in self.known_prices:
            old, new = parse_price(self.known_prices[item_id]), parse_price(price)
            if old is not None and new is not None and old != new:
                self.price_changes.append({
                    "item_id": item_id, "changed_at": now,
                    "old_price": self.known_prices[item_id], "new_price": price,
                })
                self.known_prices[item_id] = price
            self.counts["already saved"] += 1
            return

        # A skipped listing isn't remembered, so one that's edited or
        # repriced later is judged afresh.
        reason = item_filter.skip_reason(
            listing, parse_price(price), self.filter_config, category.get("brand")
        )
        if reason:
            self.counts[f"skipped: {reason}"] += 1
            return
        self.known_prices[item_id] = price
        self.new.append({
            "item_id": item_id,
            "found_at": now,
            "search": category["name"],
            "brand": listing.get("brand", ""),
            "item_type": item_filter.item_type(listing.get("title")) or "",
            "title": listing.get("title", ""),
            "size": listing.get("size", ""),
            "condition": listing.get("condition", ""),
            "price": price,
            "currency": listing.get("currency", ""),
        })


def scrape():
    config = load_config()
    extract_script = load_extract_script()
    started_at = datetime.now(timezone.utc)
    run = Run(data_store.load_prices(), item_filter.load_filter())
    pages_read = errors = 0

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            page = browser.new_context(user_agent=USER_AGENT).new_page()

            for category in config["categories"]:
                pages = category.get("pages", config.get("pages_per_category", 2))
                for page_number in range(1, pages + 1):
                    url = build_url(config["base_url"], category["path"], page_number,
                                    config.get("order"))
                    label = f"{category['name']} page {page_number}"
                    try:
                        page.goto(url, wait_until="domcontentloaded", timeout=30000)
                        page.wait_for_timeout(2000)
                        result = page.evaluate(extract_script)
                        if not result.get("success"):
                            raise RuntimeError(result.get("error"))

                        now = datetime.now(timezone.utc).isoformat(timespec="seconds")
                        saved_before = len(run.new)
                        for listing in result["listings"]:
                            run.add(listing, category, now)
                        pages_read += 1
                        print(f"{label}: {len(result['listings'])} listings, "
                              f"{len(run.new) - saved_before} new")
                    except Exception as e:
                        errors += 1
                        print(f"{label}: failed ({e})")
                    time.sleep(random.uniform(2, 6))

            browser.close()
    finally:
        # Also runs if the scrape is cut short, so what was read is kept.
        data_store.save_run(started_at, run.new, run.price_changes)

    print(f"\nDone. {len(run.new)} new listings and {len(run.price_changes)} price changes "
          f"saved from {pages_read} pages, {errors} pages failed.")
    print(dict(run.counts))
    if not pages_read:
        sys.exit("No page could be read. Vinted may be blocking the scraper, "
                 "or its page layout has changed (see extract.js).")


if __name__ == "__main__":
    scrape()
