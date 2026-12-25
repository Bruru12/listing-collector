# Listing collector

Reads a list of searches on Vinted, newest first, and saves the listings
that are new since the last run as compressed CSV files.

- `categories.json`: the searches, and how many pages to read for each.
- `scraper.py`: reads each page and works out what's new or has changed price.
- `extract.js`: pulls the listings out of a page.
- `item_filter.py` / `item_filter.json`: which new listings to leave out.
- `data_store.py`: saves the results, and explains the file layout.
- `smoke_test.py`: reads four pages and saves nothing, to check that
  everything works on the live site.

## Running it

```
pip install -r requirements.txt
playwright install chromium
python scraper.py
```

Results go in `data/`, or the folder named in the `DATA_DIR` environment
variable. If that folder is a clone of a git repo, each run is committed
and pushed to it.

`.github/workflows/scrape.yml` runs it every 6 hours. It needs two
repository secrets: `DATA_REPO`, the storage repo as `owner/name`, and
`DATA_TOKEN`, an access token that can read and write its contents.
