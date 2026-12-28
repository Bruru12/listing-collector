# Listing collector

Reads a list of searches on Vinted, newest first, and saves the listings
that are new since the last run as compressed CSV files.

- `categories.json`: the searches, newest first. Each one is read until a page
  has almost nothing new, up to `max_pages`.
- `scraper.py`: reads each page and works out what's new or has changed price.
- `extract.js`: pulls the listings out of a page.
- `item_filter.py` / `item_filter.json`: which new listings to leave out.
- `check_sold.py` / `sold_checks.json`: follows a sample of saved listings
  until they sell, are deleted or go stale.
- `data_store.py`: saves the results, and explains the file layout.
- `stats.py`: sums up what's been saved, for the dashboard.
- `docs/`: the dashboard, a web page that reads that summary from the storage
  repo with a token its viewer types in. The page itself holds no data.
- `docs/voice/`: reads the dashboard's summary out loud, inside the browser. It
  uses the open Kokoro-82M voice model, ONNX Runtime Web and phonemizer.js
  (built on eSpeak NG), each under its own licence.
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

`.github/workflows/scrape.yml` runs the scraper every 3 hours, and
`check_sold.yml` runs the sold checks once a day. They need two repository
secrets: `DATA_REPO`, the storage repo as `owner/name`, and
`DATA_TOKEN`, an access token that can read and write its contents.
