"""
stats.py

Sums up everything saved so far in stats.json, in the data folder, for the
dashboard in docs/ to show. Run it after a scrape or a sold check:

  python stats.py
"""

import json
import statistics
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone

import data_store
from scraper import load_config, parse_price

RUNS_SHOWN = 40
DAYS_SHOWN = 30
SOLD_SHOWN = 15


def median(prices):
    return round(statistics.median(prices), 2) if prices else None


def build(now):
    day_ago = (now - timedelta(days=1)).isoformat()
    names = {c["name"]: c["brand"] for c in load_config()["categories"]}
    days = defaultdict(Counter)

    # Listings go by the search that found them, as sellers often leave the
    # brand out or pick a sub-brand.
    total, recent, asking, item_types = Counter(), Counter(), defaultdict(list), Counter()
    runs = defaultdict(Counter)
    for row in data_store.read("listings"):
        brand = names.get(row["search"], row["search"])
        total[brand] += 1
        item_types[row["item_type"] or "other"] += 1
        days[row["found_at"][:10]]["new"] += 1
        runs[row["run"]]["new"] += 1
        if row["found_at"] >= day_ago:
            recent[brand] += 1
        price = parse_price(row["price"])
        if price is not None:
            asking[brand].append(price)

    ended, sold, sold_prices, days_to_sell = Counter(), Counter(), defaultdict(list), []
    last_sold = []
    for ending in data_store.ENDINGS:
        for row in data_store.read(ending):
            ended[ending] += 1
            days[row["ended_on"]][ending] += 1
            if ending == "sold":
                brand = names.get(row["search"], row["search"])
                sold[brand] += 1
                last_sold = [*last_sold, row][-SOLD_SHOWN:]
                # A "source" means another checker added it. Those listings
                # weren't picked at random, so they'd skew what's typical.
                if row.get("source"):
                    continue
                days_to_sell.append(int(row["days_max"]))
                price = parse_price(row["final_price"])
                if price is not None:
                    sold_prices[brand].append(price)
    for row in data_store.read("checks"):
        days[row["checked_at"][:10]]["checked"] += 1

    batches = data_store.load_batches()
    followed = Counter(names.get(row["search"], row["search"]) for row in batches)
    today = now.date().isoformat()

    for row in data_store.read("page_stats"):
        run = runs[row["run"]]
        run["pages"] += 1
        for column in ("listings", "already_saved", "skipped"):
            run[column] += int(row[column])

    return {
        "updated_at": now.isoformat(timespec="seconds"),
        "listings": total.total(),
        "listings_24h": recent.total(),
        "price_changes": sum(1 for _ in data_store.read("price_changes")),
        "checks": sum(day["checked"] for day in days.values()),
        "ended": {ending: ended[ending] for ending in data_store.ENDINGS},
        "days_to_sell": median(days_to_sell),
        "batches": [sum(row["batch"] == number for row in batches)
                    for number in data_store.BATCHES],
        "due_now": sum(row["next_check"] <= today for row in batches),
        "next_check": min((row["next_check"] for row in batches), default=None),
        "brands": [{
            "name": brand, "listings": total[brand], "listings_24h": recent[brand],
            "asking": median(asking[brand]), "followed": followed[brand],
            "sold": sold[brand], "sold_price": median(sold_prices[brand]),
        } for brand in sorted({*names.values(), *total}, key=lambda brand: -total[brand])],
        "item_types": dict(item_types.most_common()),
        "days": [{"day": day, **days[day]} for day in sorted(days)[-DAYS_SHOWN:]],
        "runs": [{"started_at": run, **runs[run]} for run in sorted(runs)[-RUNS_SHOWN:]],
        "last_sold": [{key: row[key] for key in ("item_id", "title", "brand", "size", "condition",
                                                 "final_price", "ended_on", "days_max")}
                      for row in reversed(last_sold)],
    }


if __name__ == "__main__":
    now = datetime.now(timezone.utc)
    stats = build(now)
    data_store.save_stats(now, stats)
    print(f"Stats updated: {stats['listings']} listings, {stats['ended']['sold']} sold.")
