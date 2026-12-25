"""
item_filter.py

Decides which new listings to leave out. Used by scraper.py on listings it
hasn't saved before.

A listing is left out when any of these is true:
  - its brand isn't the one that was searched for (the site matches the
    word anywhere in a listing). Clothing with no brand filled in is kept
  - for a strict brand, it isn't recognisably clothing, or has no brand
    filled in and the title doesn't name the brand either
  - the title contains one of its brand's blocked_words
  - its condition is in skip_conditions
  - it's a children's item, or something that isn't clothing
  - its price is under min_price, or under its brand and item type's entry
    in min_price_overrides
  - its price and its brand and item type's entry in typical_sold_price are
    both under low_value_cutoff

The settings come from item_filter.json. A copy in the data folder (see
data_store.py) is used instead of the one here if there is one.
"""

import json
import re
from pathlib import Path

import data_store

CONFIG_PATHS = [
    data_store.DATA_DIR / "item_filter.json",
    Path(__file__).parent / "item_filter.json",
]

# Matched against Vinted's own brand field, first match wins.
BRANDS = [(name, re.compile(pattern)) for name, pattern in [
    ("Nike", r"nike|^jordan|air jordan"),
    ("Adidas", r"adidas|yeezy"),
    ("Carhartt", r"carhart"),
    ("Ralph Lauren", r"ralph lauren|polo ralph"),
    ("The North Face", r"north face|tnf"),
    ("Stone Island", r"stone island"),
    ("CP Company", r"c\.?p\.? company"),
    ("Arc'teryx", r"arc.?teryx"),
    ("Patagonia", r"patagonia"),
    ("Barbour", r"barbour"),
    ("Rab", r"\brab\b"),
    ("Berghaus", r"berghaus"),
    ("Stussy", r"st[uü]ssy"),
    ("Supreme", r"\bsupreme\b(?! products)"),
    ("Palace", r"(?<!crystal )\bpalace\b"),
    ("Corteiz", r"corteiz|crtz"),
    ("Represent", r"\brepresent\b"),
    ("Ed Hardy", r"ed hardy"),
    ("Levis", r"levi'?s?\b"),
    ("New Balance", r"new balance"),
    ("Asics", r"asics"),
    ("Saucony", r"saucony"),
    ("Hoka", r"hoka"),
    ("Salomon", r"salomon"),
    ("On", r"^on cloud|^on running|^on$|on cloud"),
    ("Dr Martens", r"dr\.? ?marten|doc marten"),
    ("Birkenstock", r"birkenstock"),
    ("UGG", r"\bugg"),
    ("Burberry", r"burberry"),
    ("Lululemon", r"lululemon"),
    ("Adanola", r"adanola"),
    ("Essentials", r"^essentials|fear of god"),
    ("Trapstar", r"trapstar"),
    ("Dickies", r"dickies"),
    ("Lacoste", r"lacoste"),
    ("Tommy Hilfiger", r"hilfiger|tommy jeans"),
    ("Fred Perry", r"fred perry"),
    ("Oakley", r"oakley"),
    ("True Religion", r"true religion"),
    ("Diesel", r"^diesel"),
    ("Columbia", r"^columbia"),
    ("Helly Hansen", r"helly hansen"),
    ("Timberland", r"timberland"),
    ("Napapijri", r"napapijri"),
    ("Harley Davidson", r"harley.?davidson"),
    ("AllSaints", r"all ?saints"),
    ("Puma", r"^puma"),
    ("Reebok", r"^reebok"),
    ("Vans", r"^vans"),
    ("Converse", r"^converse"),
    ("Umbro", r"^umbro"),
    ("Miss Me", r"^miss me"),
    ("Jaded London", r"jaded london"),
    ("Montirex", r"montirex"),
    ("Clarks", r"^clarks"),
    ("Crocs", r"^crocs"),
    ("Gymshark", r"gymshark"),
]]

# Matched against the title, first match wins, so order matters: "denim
# jacket" has to reach jacket before jeans, "cargo shorts" shorts before
# trousers.
ITEM_TYPES = [(name, re.compile(pattern)) for name, pattern in [
    ("tracksuit", r"track ?suit|\bset\b"),
    ("hoodie", r"hood(ie|y|ed)|hoodi\b|hoddie|\bhood\b|zip.?up"),
    ("quarter_zip", r"(1/4|quarter|half|1/2).?zip"),
    ("gilet", r"gilet|body ?warmer"),
    ("jacket", r"jacket|coat|puffer|parka|windbreaker|fleece|anorak|bomber"),
    ("tshirt", r"\bt.?shirts?\b|\btees?\b|long ?sleeve|short sleeve"),
    ("jeans", r"\bjeans?\b|denim|\b50[15]\b"),
    ("shorts", r"\bshorts?\b(?! sleeve)"),
    ("jumper", r"sweat ?shirt|jumper|sweater|crew ?neck|pullover|knit|cardigan"),
    ("polo", r"\bpolo (shirt|top)|polo$"),
    ("shirt", r"\bshirt\b|flannel"),
    ("leggings", r"leggings?"),
    ("trousers", r"trousers?|jogger|pants|cargo|bottoms|chino"),
    ("top", r"\btop\b|\bvest\b|jersey"),
    ("accessory", r"\bbag\b|backpack|\bcaps?\b|\bhat\b|beanie"),
    ("shoes", r"trainer|shoe|sneaker|boots?\b|air ?(max|force)|dunk|samba|gazelle"
              r"|spezial|jordan|clog|sandal|slider|slipper|\buk ?\d"),
]]

KIDS_TITLE = re.compile(
    r"\b(kids?|child|childs|children|childrens|infants?|toddlers?|boys?|girls?"
    r"|juniors?|jr|youth)\b"
    r"|\bbaby\b(?! (blue|pink))"
    r"|\bage[sd]? ?\d"
    r"|\b\d+ ?(-|to) ?\d+ ?(y|yrs?|years?|m|mths?|months?)\b"
)
KIDS_SIZE = re.compile(r"year|month|\bcm\b|child|infant|baby|junior|kid")

JUNK_TITLE = re.compile(
    r"\b(socks?|boxers?|boxer shorts|briefs?|underwear|bundle|job ?lot|box only"
    r"|empty box|key ?ring|stickers?|shoe ?laces|poster|mug|dust ?bag"
    r"|carrier bag|shopping bag)\b"
)


def load_filter():
    path = next((path for path in CONFIG_PATHS if path.exists()), CONFIG_PATHS[0])
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def _clean(value):
    return (value or "").lower().replace("\u2019", "'").strip()


def _first_match(patterns, text):
    return next((name for name, pattern in patterns if pattern.search(text)), None)


def brand_of(brand):
    return _first_match(BRANDS, _clean(brand))


def item_type(title):
    return _first_match(ITEM_TYPES, _clean(title))


# Vinted's card text has no condition or size for some items (bags,
# stickers...), and extract.js then leaves the brand inside the title:
# "Supreme sticker, Brand: Supreme".
BRAND_IN_TITLE = re.compile(r"^(.*?),\s*brand:\s*([^,]+)", re.I)

# Sizes that say nothing about whether an item is clothing.
VAGUE_SIZE = re.compile(r"^$|one size|adjustable|other|single|double|king|\bcm\b|\bmm\b")


def fill_brand_from_title(listing):
    """Move a brand left inside the title into the brand field, in place."""
    match = BRAND_IN_TITLE.search(listing.get("title") or "")
    if match and not listing.get("brand"):
        listing["title"], listing["brand"] = match[1].strip(), match[2].strip()


def matches_brand(name, text):
    return bool(dict(BRANDS)[name].search(_clean(text)))


def is_wearable(title, size):
    if not VAGUE_SIZE.search(_clean(size)):
        return True
    # "set" alone means a tracksuit on clothing, but a puzzle or a pair of
    # microphones when there's no clothing size.
    return item_type(re.sub(r"\bset\b", "", _clean(title))) is not None


def is_kids(title, size):
    return bool(KIDS_TITLE.search(_clean(title)) or KIDS_SIZE.search(_clean(size)))


def skip_reason(listing, price, config, search_brand=None):
    """Why this listing is left out, or None if it should be saved. price is the
    already-parsed number, or None if it couldn't be read - those are kept,
    since there's nothing to judge them on. search_brand is the BRANDS name
    the search was for; without it the brand checks are left out."""
    title = _clean(listing.get("title"))

    brand = brand_of(listing.get("brand"))

    if search_brand:
        strict = search_brand in config["strict_brands"]
        if listing.get("brand"):
            if not matches_brand(search_brand, listing["brand"]):
                return "wrong brand"
        elif not matches_brand(search_brand, title) and (
            strict or not is_wearable(title, listing.get("size"))
        ):
            return "wrong brand"
        # A collaboration ("adidas x Palace") is valued as the brand searched for.
        brand = search_brand
        if any(word in title for word in config["blocked_words"].get(brand, [])):
            return "random item"
        if strict and not is_wearable(title, listing.get("size")):
            return "random item"
    if listing.get("condition") in config["skip_conditions"]:
        return "condition"
    if is_kids(title, listing.get("size")):
        return "kids"
    if JUNK_TITLE.search(title):
        return "junk"
    if price is None:
        return None
    if price < config["min_price"]:
        return "too cheap"

    kind = item_type(title)
    if price < config["min_price_overrides"].get(brand, {}).get(kind, 0):
        return "low price"
    usual = config["typical_sold_price"].get(brand, {}).get(kind)
    cutoff = config["low_value_cutoff"]
    if usual is not None and usual < cutoff and price < cutoff:
        return "low price"
    return None
