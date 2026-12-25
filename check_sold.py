"""
check_sold.py

Finds out what happened to saved listings by opening their own pages.

Each day's new listings are sampled (listings_per_day in sold_checks.json)
and the sampled ones are opened again when they reach each age in
check_on_days, until they turn out to be sold or deleted. Results are
saved by data_store.py:

  sold      the page has Vinted's "Sold" badge
  deleted   the page no longer exists, which doesn't say whether it sold
  for sale  the listing is there without the badge

A page that's blocked, slow or not recognised is never guessed at. It
isn't saved, so it's simply still due on the next run.

Run it with:         python check_sold.py
Test some listings:  python check_sold.py <item id> ...   (saves nothing)
"""

import hashlib
import json
import math
import random
import re
import sys
import time
from collections import Counter, defaultdict
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

from playwright.sync_api import TimeoutError as PlaywrightTimeoutError
from playwright.sync_api import sync_playwright

import data_store
from scraper import USER_AGENT

SETTINGS_PATH = Path(__file__).parent / "sold_checks.json"
ITEM_URL = "https://www.vinted.co.uk/items/{}"

# How long after its last check date a listing can still be checked, to
# make up for failed runs. After that it's left alone.
LAST_CHECK_GRACE = timedelta(days=7)

# This many unreadable pages in a row means Vinted is blocking us, so stop.
MAX_UNKNOWN_IN_A_ROW = 15

# Only text is read, so these would be downloaded for nothing.
UNNEEDED_RESOURCES = {"image", "media", "font", "stylesheet"}

# These class names are used all over the page, so the text has to match too.
BADGE_SELECTOR = "div.web_ui__Cell__body"
PRICE_SELECTOR = "p.web_ui__Text__subtitle"
PRICE_TEXT = re.compile(r"^£\s*([\d,]+(?:\.\d+)?)$")


def pick_sample(listings, per_day):
    """Up to per_day listings from each day, spread over searches and item types.

    A group gets a share in proportion to the square root of its size:
    busy groups get more, but can't crowd out small ones. The choice depends
    only on the listings themselves, so every run picks the same ones without
    having to store them, and raising per_day only ever adds to the sample.
    """
    days = defaultdict(lambda: defaultdict(list))
    for row in listings:
        days[row["found_at"][:10]][row["search"], row["item_type"]].append(row)

    sample = []
    for groups in days.values():
        ranked = []
        for rows in groups.values():
            rows.sort(key=lambda row: _hash(row["item_id"]))
            ranked += [((rank + 1) / math.sqrt(len(rows)), _hash(row["item_id"]), row)
                       for rank, row in enumerate(rows)]
        ranked.sort(key=lambda entry: entry[:2])
        sample += [row for _, _, row in ranked[:per_day]]
    return sample


def _hash(text):
    return hashlib.sha256(text.encode()).hexdigest()


def due(listings, checks, settings, now):
    """The sampled listings that should be opened now."""
    finished = {row["item_id"] for row in checks if row["result"] != "for sale"}
    last_check = {}
    for row in checks:
        last_check[row["item_id"]] = max(
            row["checked_at"], last_check.get(row["item_id"], ""))

    days = sorted(settings["check_on_days"])
    # A day is only sampled once it's over, as its listings aren't all in yet.
    today = now.date().isoformat()
    past = [row for row in listings if row["found_at"][:10] < today]

    result = []
    for row in pick_sample(past, settings["listings_per_day"]):
        if row["item_id"] in finished:
            continue
        found = datetime.fromisoformat(row["found_at"])
        if now > found + timedelta(days=days[-1]) + LAST_CHECK_GRACE:
            continue
        reached = [found + timedelta(days=day) for day in days
                   if found + timedelta(days=day) <= now]
        if not reached:
            continue
        checked = last_check.get(row["item_id"])
        if checked is None or datetime.fromisoformat(checked) < reached[-1]:
            result.append(row)
    return result


def check_page(page, item_id):
    """Returns (result, price), or (None, reason) if the page can't be read."""
    try:
        response = page.goto(ITEM_URL.format(item_id), wait_until="domcontentloaded",
                             timeout=20000)
        if response is None:
            return None, "no response"
        if response.status in (404, 410):
            return "deleted", ""
        if response.status != 200:
            return None, f"status {response.status}"

        price = ""
        try:
            page.wait_for_selector(PRICE_SELECTOR, timeout=5000)
        except PlaywrightTimeoutError:
            pass
        for text in page.locator(PRICE_SELECTOR).all_inner_texts():
            match = PRICE_TEXT.match(text.strip())
            if match:
                price = match[1].replace(",", "")
                break
        if not price:
            # Every real listing shows a price, so this isn't one.
            return None, "no price on the page"

        badges = page.locator(BADGE_SELECTOR).all_inner_texts()
        sold = any(text.strip().lower() == "sold" for text in badges)
        return ("sold" if sold else "for sale"), price
    except Exception as e:
        return None, type(e).__name__


@contextmanager
def open_page():
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_context(user_agent=USER_AGENT).new_page()
        page.route("**/*", lambda route: route.abort()
                   if route.request.resource_type in UNNEEDED_RESOURCES
                   else route.continue_())
        yield page
        # Otherwise requests still in flight fill the log with errors.
        page.unroute_all(behavior="ignoreErrors")
        browser.close()


def test(item_ids):
    with open_page() as page:
        for item_id in item_ids:
            result, detail = check_page(page, item_id)
            print(f"{item_id}: {result or 'unknown'} ({detail})")
            time.sleep(random.uniform(2, 5))


def main():
    with open(SETTINGS_PATH, encoding="utf-8") as f:
        settings = json.load(f)
    started_at = datetime.now(timezone.utc)
    to_check = due(list(data_store.load_listings()), list(data_store.load_checks()),
                   settings, started_at)
    # In a random order, so a run that's cut short doesn't favour any brand.
    random.shuffle(to_check)
    print(f"{len(to_check)} listings to check.")

    checks, counts, unknown_in_a_row = [], Counter(), 0
    stop_at = time.monotonic() + settings["max_minutes"] * 60
    try:
        with open_page() as page:
            for row in to_check:
                if time.monotonic() > stop_at:
                    print("Out of time. The rest are still due next run.")
                    break
                result, detail = check_page(page, row["item_id"])
                if result:
                    unknown_in_a_row = 0
                    counts[result] += 1
                    checks.append({
                        "item_id": row["item_id"],
                        "checked_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                        "result": result,
                        "price": detail,
                    })
                else:
                    unknown_in_a_row += 1
                    counts[f"unknown: {detail}"] += 1
                    if unknown_in_a_row == MAX_UNKNOWN_IN_A_ROW:
                        break
                time.sleep(random.uniform(2, 5))
    finally:
        # Also runs if the job is cut short, so finished checks are kept.
        data_store.save_checks(started_at, checks)

    print(f"Done. {len(checks)} checks saved.")
    print(dict(counts))
    if unknown_in_a_row == MAX_UNKNOWN_IN_A_ROW:
        sys.exit(f"Stopped after {MAX_UNKNOWN_IN_A_ROW} unreadable pages in a row. Vinted may be "
                 "blocking the checks, or its listing page has changed.")


if __name__ == "__main__":
    if sys.argv[1:]:
        test(sys.argv[1:])
    else:
        main()
