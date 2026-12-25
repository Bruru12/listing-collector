"""
smoke_test.py

Read-only check that Vinted still lets the scraper in and that the search
links, extract.js and item_filter.py work on the live site. Reads the
first page of a few searches, counts what would be saved or skipped, and
saves nothing. Add --show to print each listing too (leave it off anywhere
the output is public).

Exits with an error if any search returns no listings, so a block or a
page change shows up as a failed run.
"""

import random
import re
import sys
import time
from collections import Counter

from playwright.sync_api import sync_playwright

import item_filter
from scraper import USER_AGENT, build_url, load_config, load_extract_script, parse_price

SEARCHES = ["brand_nike", "brand_carhartt", "brand_supreme", "brand_palace"]


def main():
    config = load_config()
    filter_config = item_filter.load_filter()
    extract_script = load_extract_script()
    failed = []

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_context(user_agent=USER_AGENT).new_page()

        for category in config["categories"]:
            if category["name"] not in SEARCHES:
                continue
            url = build_url(config["base_url"], category["path"], 1, config.get("order"))
            response = page.goto(url, wait_until="domcontentloaded", timeout=30000)
            page.wait_for_timeout(2000)
            listings = page.evaluate(extract_script).get("listings", [])
            print(f"\n[{category['name']}] {url}")
            print(f"  status {response.status}, title {page.title()!r}, {len(listings)} listings")
            if not listings:
                failed.append(category["name"])
                continue

            # Listing ids only ever go up, so newest first should show mostly
            # descending ids. Not all of them: sellers can pay to have an
            # older listing bumped back up.
            ids = [int(m[1]) for m in (re.search(r"/items/(\d+)", l["url"]) for l in listings) if m]
            falling = sum(a > b for a, b in zip(ids, ids[1:]))
            print(f"  newest-first check: {falling} of {max(len(ids) - 1, 0)} steps go down in id")

            results = Counter()
            for listing in listings:
                item_filter.fill_brand_from_title(listing)
                reason = item_filter.skip_reason(
                    listing, parse_price(listing.get("price")), filter_config, category["brand"]
                )
                results[reason or "saved"] += 1
                if "--show" in sys.argv:
                    print(f"    {reason or 'SAVE':<12} {listing.get('price'):>7}  "
                          f"{listing.get('brand')} | {listing.get('title')} | {listing.get('size')}")
            print(f"  {dict(results)}")
            time.sleep(random.uniform(2, 6))

        browser.close()

    if failed:
        sys.exit(f"\nNo listings found for: {', '.join(failed)}")
    print("\nAll searches returned listings.")


if __name__ == "__main__":
    main()
