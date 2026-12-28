// The Deals page: listings priced well below what the same item normally sells for.

const Deals = (() => {
  const WHY = ["Already sold", "Looks fake", "Wrong item", "Price is off", "Not my style"];
  const FILTERS = ["deal-find", "deal-brand", "deal-gap", "deal-sort", "deal-all"];
  const TABS = { new: "To check", buy: "I'd buy", skip: "Not for me", out: "Filtered out" };
  const PAGE = 40;
  let deals = [], reviews = {}, login = null, tab = "new", limit = PAGE, text = "", loadedAt = 0;
  const keep = new Set(); // just marked, so they stay put until the view changes

  const pounds = n => "£" + (Number.isInteger(+n) ? +n : (+n).toFixed(2));
  const when = time => new Date(time).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const itemLink = (id, props) => el("a", { href: `https://www.vinted.co.uk/items/${encodeURIComponent(id)}`, target: "_blank", rel: "noopener", ...props });
  const unsure = deal => !!deal.check || deal.verdict === "unsure";
  const placeOf = deal => Sync.get(deal.id)?.choice || (deal.verdict === "out" ? "out" : "new");

  // A review can only make a deal less trusted, never more.
  function review(deal) {
    const rank = { ok: 0, waiting: 0, unsure: 1, out: 2 };
    const mine = Object.hasOwn(reviews, deal.id) ? reviews[deal.id] : null;
    if (!mine || deal.verdict === "out" || !rank[mine.verdict]) return deal;
    if (rank[mine.verdict] < rank[deal.verdict]) return deal;
    return { ...deal, verdict: mine.verdict, why: [mine.why, ...deal.why] };
  }

  function priceBar(deal) {
    const most = Math.max(deal.hi, deal.normal) * 1.12;
    const at = value => `${Math.min(100, value / most * 100)}%`;
    const range = el("i"), normal = el("u"), asking = el("em");
    range.style.left = at(deal.lo);
    range.style.right = `calc(100% - ${at(deal.hi)})`;
    normal.style.left = at(deal.normal);
    asking.style.left = at(deal.price);
    const bar = el("div", { className: "bar", role: "img" }, range, normal, asking);
    bar.setAttribute("aria-label", `Asking ${pounds(deal.price)}, normally sells for ${pounds(Math.round(deal.normal))}`);
    return bar;
  }

  function pastSales(deal) {
    if (!deal.sold?.length) return null;
    const box = el("details", { className: "past" }, el("summary", { textContent: "See the past sales behind this price" }));
    // Built when it's opened, as there can be thousands of these.
    box.addEventListener("toggle", () => {
      if (box.children.length > 1) return;
      box.append(el("p", { textContent: `${deal.sales > deal.sold.length ? `The newest ${deal.sold.length} of ${deal.sales}` : plural(deal.sold.length, "sale")}, ${deal.scope}. All are confirmed sold prices, not asking prices. Old listings may no longer open.` }),
        saleList(deal.sold));
    });
    return box;
  }

  function saleList(sales) {
    return el("ol", { className: "sales" }, ...sales.map(([id, title, size, condition, price, on]) => el("li", {},
      el("b", { textContent: pounds(price) }), itemLink(id, { textContent: title }),
      el("span", { textContent: [size && `Size ${size}`, condition, `sold ${new Date(on + "T12:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`].filter(Boolean).join(", ") }))));
  }

  function choiceButton(label, on, act) {
    const button = el("button", { type: "button", textContent: label });
    button.setAttribute("aria-pressed", on);
    button.addEventListener("click", act);
    return button;
  }

  function row(deal) {
    const mark = Sync.get(deal.id);
    const line = (textContent, className = "") => el("p", { textContent, className });
    const choose = (choice, why, label) => {
      Sync.set(deal.id, choice, why, deal.brand);
      keep.add(deal.id);
      const open = [...item.querySelectorAll("details")].map(box => box.open);
      const fresh = row(deal);
      fresh.querySelectorAll("details").forEach((box, i) => { box.open = open[i]; });
      item.replaceWith(fresh);
      [...fresh.querySelectorAll("button")].find(button => button.textContent === label)?.focus();
      drawTabs();
    };
    const warnings = [deal.check, ...(deal.verdict === "unsure" ? deal.why : [])].filter(Boolean);
    const saving = Math.round((1 - deal.price / deal.normal) * 100);
    const item = el("li", {},
      el("div", {},
        el("h3", { textContent: deal.title }),
        line(`${deal.brand} ${deal.product}`),
        line(`${[deal.size && `Size ${deal.size}`, deal.cond].filter(Boolean).join(", ")}. Found ${when(deal.found)}`),
        deal.verdict === "out" ? line(`Filtered out: ${deal.why.join(". ")}`, "warn")
          : warnings.length ? line(`Check first: ${warnings.join(". ")}`, "warn") : null,
        deal.verdict === "waiting" ? line("Second check still to come", "warn") : null,
        deal.checked && deal.verdict !== "out" ? line(`Still for sale when checked ${when(deal.checked)}`) : null,
        deal.reviews != null ? line(`Seller has ${plural(+deal.reviews, "review")}, ${plural(+deal.photos, "photo")}`) : null,
        deal.about ? el("details", {}, el("summary", { textContent: "What the seller says" }), deal.about) : null),
      el("div", {},
        el("div", { className: "price" }, el("b", { textContent: pounds(deal.price) }),
          deal.was ? el("s", { textContent: pounds(deal.was) }) : null,
          el("span", { textContent: `${pounds(Math.round(deal.normal - deal.price))} below (${saving}%)` })),
        priceBar(deal),
        line(`Normally ${pounds(Math.round(deal.normal))}, from ${deal.sales} sales ${deal.scope}${deal.with_fee ? `. ${pounds(deal.with_fee)} with the buyer fee` : ""}`)),
      el("div", { className: "act" },
        itemLink(deal.id, { className: "go", textContent: "View on Vinted" }),
        el("div", { className: "two" },
          choiceButton("I'd buy", mark?.choice === "buy", () => choose(mark?.choice === "buy" ? "" : "buy", "", "I'd buy")),
          choiceButton("Not for me", mark?.choice === "skip", () => choose(mark?.choice === "skip" ? "" : "skip", "", "Not for me")))),
      pastSales(deal),
      mark?.choice === "skip" ? el("div", { className: "why" }, el("span", { textContent: "Why?" }),
        ...WHY.map(why => choiceButton(why, mark.why === why, () => choose("skip", mark.why === why ? "" : why, why)))) : null);
    return item;
  }

  // A favourite is a brand marked "I'd buy" at least twice, and more often than
  // not. "Already sold" isn't a no.
  function favourites() {
    const count = new Map();
    for (const { choice, why, brand } of Sync.all()) {
      if (!brand || why === "Already sold") continue;
      const tally = count.get(brand) ?? [0, 0];
      tally[choice === "buy" ? 0 : 1]++;
      count.set(brand, tally);
    }
    return new Set([...count].filter(([, [yes, no]]) => yes > 1 && yes > no).map(([brand]) => brand));
  }

  function drawTabs() {
    const count = { new: 0, buy: 0, skip: 0, out: 0 };
    for (const deal of deals) {
      const place = placeOf(deal);
      if (place !== "new" || !unsure(deal) || $("deal-all").checked) count[place]++;
    }
    $("deal-tabs").replaceChildren(...Object.entries(TABS).map(([name, label]) =>
      choiceButton(`${label} ${num(count[name])}`, tab === name, () => {
        tab = name; reset();
        $("deal-tabs").children[Object.keys(TABS).indexOf(name)].focus();
      })));
  }

  function drawMessage() {
    const { problem } = Sync.status;
    const box = $("deal-message");
    box.hidden = !problem;
    if (problem === "offline") box.textContent = "Your choices are saved in this browser, but can't be shared with your other devices right now. This will catch up by itself.";
    if (problem === "permission") box.replaceChildren("Your choices are only saved in this browser for now. To share them with your other devices, ",
      el("a", { href: "https://github.com/settings/personal-access-tokens", target: "_blank", rel: "noopener", textContent: "open your token on GitHub" }),
      ", press Edit, set Issues to \"Read and write\", and save. Then reload this page.");
  }

  function draw() {
    if (!deals.length) return;
    const words = $("deal-find").value.trim().toLowerCase().split(/\s+/);
    const brand = $("deal-brand").value, gap = +$("deal-gap").value, all = $("deal-all").checked;
    const liked = favourites();
    const newest = (a, b) => b.found.localeCompare(a.found);
    const order = {
      found: newest,
      fav: (a, b) => liked.has(b.brand) - liked.has(a.brand) || newest(a, b),
      gap: (a, b) => (b.normal - b.price) - (a.normal - a.price),
      pct: (a, b) => a.price / a.normal - b.price / b.normal,
    }[$("deal-sort").value];
    const list = deals.filter(deal => (keep.has(deal.id) || placeOf(deal) === tab)
      && (tab !== "new" || all || !unsure(deal))
      && (!brand || deal.brand === brand) && deal.normal - deal.price >= gap
      && words.every(word => `${deal.title} ${deal.brand} ${deal.product}`.toLowerCase().includes(word))).sort(order);
    $("deal-list").replaceChildren(...list.slice(0, limit).map(row));
    $("deal-more").hidden = list.length <= limit;
    $("deal-more").textContent = `Show more (${num(list.length - limit)} left)`;
    $("deal-none").hidden = !!list.length;
    $("deal-none").textContent = { new: "Nothing left to check with these filters.", buy: "Deals you mark \"I'd buy\" will show here.",
      skip: "Deals you mark \"Not for me\" will show here.", out: "Nothing has been filtered out." }[tab];
    const live = deals.filter(deal => deal.verdict !== "out"), good = live.filter(deal => !unsure(deal)).length;
    const checked = deals.map(deal => deal.checked || "").sort().pop();
    $("deal-fresh").textContent = `${num(good)} items priced well below what they normally sell for.${checked ? ` Last checked ${when(checked)}.` : ""}`;
    $("deal-all-label").textContent = `Show ${num(live.length - good)} less certain ones`;
    drawTabs();
    drawMessage();
  }

  function reset() { keep.clear(); limit = PAGE; draw(); }

  function saveFilters() {
    localStorage.setItem("deal-filters", JSON.stringify(FILTERS.map(id => $(id).type === "checkbox" ? $(id).checked : $(id).value)));
  }

  function loadFilters() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem("deal-filters")); } catch { /* start fresh */ }
    if (!Array.isArray(saved)) return;
    FILTERS.forEach((id, i) => {
      const field = $(id);
      if (field.type === "checkbox") return void (field.checked = !!saved[i]);
      field.value = saved[i] ?? "";
      if (field.tagName === "SELECT" && field.selectedIndex < 0) field.selectedIndex = 0;
    });
  }

  let raw = [];
  async function load(first = false) {
    loadedAt = Date.now();
    const [found, checked] = await Promise.allSettled([
      github("/contents/deals.json?ref=deals-data", { ...login, raw: true }), Sync.reviews()]);
    if (found.status === "rejected") {
      if (first) throw found.reason;
      if (!deals.length) $("deal-fresh").textContent = "The deals did not load. They'll be tried again in a few minutes.";
      return;
    }
    raw = found.value;
    if (checked.status === "fulfilled") reviews = checked.value;
    const now = JSON.stringify([raw, reviews]);
    if (now === text) return;
    const fresh = !text;
    text = now;
    deals = raw.map(review);
    if (fresh) {
      $("deal-brand").append(...[...new Set(deals.map(deal => deal.brand))].sort().map(name => new Option(name, name)));
      loadFilters();
    }
    draw();
  }

  return {
    pounds, saleList, choiceButton,
    start(newLogin) {
      const again = login;
      login = newLogin;
      Sync.start(login, news => news ? draw() : drawMessage());
      if (!again) {
        for (const id of FILTERS) $(id).addEventListener("input", () => { saveFilters(); reset(); });
        $("deal-more").addEventListener("click", () => { limit += PAGE; draw(); });
      }
      return load(true);
    },
    // Called often. New deals only arrive every few hours, so this checks every 5 minutes.
    refresh() { if (login && Date.now() - loadedAt > 5 * 60_000) { load(); Sync.sync(); } },
  };
})();
