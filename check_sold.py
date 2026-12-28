"""
check_sold.py

Follows a sample of saved listings by opening their own pages until they
sell, are deleted, or have been for sale so long that they count as dead.

Each day's new listings are sampled (listings_per_day in sold_checks.json),
unless checks have fallen behind.
A followed listing starts in batch 1 and moves up a batch each time it's
found to be still for sale, up to batch 4, where it stays and its week
count goes up instead. days_between_checks is the wait in each batch:

  batch 1   checked 3 days after it was found
  batch 2   checked 4 days later
  batch 3   checked 7 days later
  batch 4   checked every 7 days, and dead after dead_after_weeks of those

Leaving the batches, it's saved under one of these (see data_store.py):

  sold        the page has Vinted's "Sold" badge
  deleted     the page no longer exists, which doesn't say whether it sold
  dead        still for sale at the end of batch 4
  unreadable  the page still loads without a listing on it after GIVE_UP_AFTER

A page that's blocked, slow or not recognised is never guessed at. The
listing keeps its place and is tried again on the next run.

Opening pages is slow, so that part can be shared between several jobs:

  python check_sold.py update            sorts finished checks into the batches
                                         and adds the new sample
  python check_sold.py parts             prints how many parts today needs
  python check_sold.py check 0 4         opens the pages due today, here the
                                         first of 4 equal parts
  python check_sold.py update            sorts what the parts found

Checks are only ever added to the store until the next update, so parts can
run side by side, and one that fails takes nothing with it.

  python check_sold.py                   does all of the above in one go
  python check_sold.py test <item id>... tries some listings, saving nothing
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
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from playwright.sync_api import TimeoutError as PlaywrightTimeoutError
from playwright.sync_api import sync_playwright

import data_store
from scraper import USER_AGENT

SETTINGS_PATH = Path(__file__).parent / "sold_checks.json"
ITEM_URL = "https://www.vinted.co.uk/items/{}"

# Listings found longer ago than this are no longer added to the sample.
SAMPLE_WINDOW = timedelta(days=7)

# How far back to look for checks that haven't been sorted into the batches.
CHECKS_WINDOW = timedelta(days=30)

# How long overdue a check can get before an unreadable page is given up on.
GIVE_UP_AFTER = timedelta(days=14)

NOT_A_LISTING = "no price on the page"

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


def start_following(batches, finished_ids, listings, settings, today):
    """Adds the sample from recent days to batch 1."""
    known = finished_ids | {row["item_id"] for row in batches}
    # A day is only sampled once it's over, as its listings aren't all in yet.
    past = [row for row in listings
            if today - SAMPLE_WINDOW <= _date(row["found_at"]) < today]
    for row in pick_sample(past, settings["listings_per_day"]):
        if row["item_id"] not in known:
            batches.append({
                **{column: row[column] for column in data_store.LISTING_COLUMNS},
                "batch": 1, "weeks": 0, "last_price": row["price"], "last_checked": "",
                "next_check": str(_date(row["found_at"])
                                  + timedelta(days=settings["days_between_checks"][0])),
            })


def record(row, result, price, settings, today):
    """Applies a check to a followed listing. Returns the row to save if that
    ends it, or None if it's still being followed."""
    found = _date(row["found_at"])
    still_there = _date(row["last_checked"] or row["found_at"])
    row["last_price"] = price or row["last_price"]

    if result == "for sale":
        row["last_checked"] = str(today)
        gaps = settings["days_between_checks"]
        if row["batch"] < len(gaps):
            row["batch"] += 1
        else:
            row["weeks"] += 1
            if row["weeks"] >= settings["dead_after_weeks"]:
                result = "dead"
        if result == "for sale":
            row["next_check"] = str(today + timedelta(days=gaps[row["batch"] - 1]))
            return None

    return {
        **{column: row[column] for column in data_store.LISTING_COLUMNS},
        "result": result,
        "ended_on": str(today),
        "final_price": row["last_price"],
        # It sold or went at some point between two checks.
        "days_min": (still_there - found).days if result != "dead" else (today - found).days,
        "days_max": (today - found).days,
    }


def _date(text):
    return date.fromisoformat(text[:10])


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
            return None, NOT_A_LISTING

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


def apply_checks(batches, checks, settings):
    """Applies saved checks to the batches. Returns the listings still being
    followed and the rows to save for those that have ended."""
    following = {row["item_id"]: row for row in batches}
    ended = []
    for check in sorted(checks, key=lambda check: check["checked_at"]):
        row = following.get(check["item_id"])
        checked_on = _date(check["checked_at"])
        # Applying a check moves next_check past it, so this also stops the
        # same one from ever counting twice.
        if row is None or checked_on < _date(row["next_check"]):
            continue
        final = record(row, check["result"], check["price"], settings, checked_on)
        if final:
            ended.append(final)
            del following[check["item_id"]]
    return list(following.values()), ended


def load_settings():
    with open(SETTINGS_PATH, encoding="utf-8") as f:
        return json.load(f)


def update():
    settings = load_settings()
    started_at = datetime.now(timezone.utc)
    today = started_at.date()

    finished_ids = data_store.load_finished_ids()
    batches = [row for row in data_store.load_batches() if row["item_id"] not in finished_ids]
    batches, ended = apply_checks(
        batches, data_store.load_checks(since=today - CHECKS_WINDOW), settings)
    finished_ids |= {row["item_id"] for row in ended}

    # If checks have fallen behind, catch up before taking on more, so the
    # number still to check can't grow without limit.
    overdue = sum(_date(row["next_check"]) < today for row in batches)
    if overdue <= settings["listings_per_day"]:
        start_following(batches, finished_ids,
                        data_store.load_listings(since=today - SAMPLE_WINDOW), settings, today)
    else:
        print(f"{overdue} checks are overdue, so no new listings are being added.")
    data_store.save_batches(started_at, batches, ended)

    print(f"Ended: {dict(Counter(row['result'] for row in ended))}")
    print(f"Following {len(batches)}: "
          f"{dict(sorted(Counter(row['batch'] for row in batches).items()))} by batch")


def parts():
    """Prints the parts today's checks should be split into, such as [0, 1, 2]."""
    settings = load_settings()
    today = datetime.now(timezone.utc).date()
    due = sum(_date(row["next_check"]) <= today for row in data_store.load_batches())
    needed = math.ceil(due / settings["checks_per_part"])
    print(json.dumps(list(range(min(max(needed, 1), settings["max_parts"])))))


def check(part=0, parts=1):
    settings = load_settings()
    started_at = datetime.now(timezone.utc)
    today = started_at.date()
    due = [row for row in data_store.load_batches()
           if _date(row["next_check"]) <= today
           and int(_hash(row["item_id"]), 16) % parts == part]
    # In a random order, so a run that's cut short doesn't favour any brand.
    random.shuffle(due)
    print(f"Part {part + 1} of {parts}: {len(due)} listings to check.")

    checks, counts, unknown_in_a_row = [], Counter(), 0
    stop_at = time.monotonic() + settings["max_minutes"] * 60
    try:
        with open_page() as page:
            for row in due:
                if time.monotonic() > stop_at:
                    print("Out of time. The rest are still due next run.")
                    break
                result, detail = check_page(page, row["item_id"])
                if result:
                    unknown_in_a_row = 0
                    counts[result] += 1
                else:
                    unknown_in_a_row += 1
                    counts[f"unknown: {detail}"] += 1
                    if unknown_in_a_row == MAX_UNKNOWN_IN_A_ROW:
                        break
                    # Being blocked says nothing about the listing, so only a
                    # page that loads and still makes no sense counts here.
                    if detail == NOT_A_LISTING and today - _date(row["next_check"]) > GIVE_UP_AFTER:
                        result, detail = "unreadable", ""
                if result:
                    checks.append({
                        "item_id": row["item_id"],
                        "checked_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                        "result": result,
                        "price": detail,
                    })
                time.sleep(random.uniform(2, 5))
    finally:
        # Also runs if the job is cut short, so finished checks are kept.
        data_store.save_checks(started_at, checks, part)

    print(f"Done. {dict(counts)}")
    if unknown_in_a_row == MAX_UNKNOWN_IN_A_ROW:
        sys.exit(f"Stopped after {MAX_UNKNOWN_IN_A_ROW} unreadable pages in a row. Vinted may be "
                 "blocking the checks, or its listing page has changed.")


def main(command=None, *args):
    if command == "test":
        test(args)
    elif command == "update":
        update()
    elif command == "parts":
        parts()
    elif command == "check":
        check(*map(int, args))
    elif command is None:
        update()
        try:
            check()
        finally:
            update()
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(*sys.argv[1:])
