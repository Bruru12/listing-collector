// The Sellers page: type a Vinted username, see what to do with each price.
//
// The check itself runs on GitHub. Asking for one opens an issue in the storage
// repo, and the answer is written into that same issue, squeezed.

const Sellers = (() => {
  const TABS = { change: "Change these", keep: "Leave these" };
  const PATIENCE = 4 * 60_000, EVERY = 1500;
  const { pounds } = Deals;
  let login = null, result = null, tab = "change", busy = false;

  async function call(path, method = "GET", body) {
    const response = await fetch(`${API}${login.repo}${path}`, {
      method, cache: "no-cache", body: body && JSON.stringify(body),
      headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${login.token}` },
    });
    if (!response.ok) throw new GitHubError(response.status);
    return response.json();
  }

  async function unsqueeze(text) {
    const bytes = Uint8Array.from(atob(text), char => char.charCodeAt(0));
    return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).json();
  }

  const pause = time => new Promise(done => setTimeout(done, time));

  async function ask(seller) {
    const { number } = await call("/issues", "POST", { title: "Seller check", body: seller });
    const began = Date.now();
    while (Date.now() - began < PATIENCE) {
      await pause(EVERY);
      const waited = Math.round((Date.now() - began) / 1000);
      say(`Reading the listings and looking up what they sell for. This usually takes about 30 seconds (${waited}s so far).`);
      const { body } = await call(`/issues/${number}`).catch(error => { if (error.status) throw error; return {}; });
      if (!body?.startsWith("gz:")) continue;
      call(`/issues/${number}`, "PATCH", { state: "closed" }).catch(() => {}); // only tidying up
      return unsqueeze(body.slice(3).split("\n")[0]);
    }
    throw new Error("slow");
  }

  function say(...parts) {
    $("seller-message").hidden = !parts.length;
    $("seller-message").className = "";
    $("seller-message").replaceChildren(...parts);
  }
  function warn(...parts) { say(...parts); $("seller-message").className = "warn"; }

  function priceBar({ price, to, market }) {
    const most = Math.max(market.hi, price, to || 0) * 1.12;
    const at = value => `${value / most * 100}%`;
    const range = el("i"), normal = el("u"), asking = el("em");
    range.style.left = at(market.lo);
    range.style.right = `calc(100% - ${at(market.hi)})`;
    normal.style.left = at(market.mid);
    asking.style.left = at(price);
    const bar = el("div", { className: "bar", role: "img" }, range, normal, asking);
    bar.setAttribute("aria-label", `Asking ${pounds(price)}, similar ones sell for about ${pounds(Math.round(market.mid))}`);
    return bar;
  }

  function row(item) {
    const line = (textContent, className = "") => el("p", { textContent, className });
    const { market } = item, shown = market && market.trust > 0;
    const money = item.currency === "GBP" ? pounds(item.price) : `${item.price} ${item.currency}`;
    const advice = { raise: "Raise to", lower: "Lower to" }[item.do];
    return el("li", {},
      el("div", {},
        el("h3", { textContent: item.title }),
        line([item.brand, item.size && `Size ${item.size}`, item.cond].filter(Boolean).join(", ")),
        line([plural(item.fav, "favourite"), item.days != null && `up at least ${plural(item.days, "day")}`].filter(Boolean).join(", "))),
      el("div", {},
        advice
          ? el("div", { className: `price ${item.do}` }, el("span", { textContent: advice }), el("b", { textContent: pounds(item.to) }), el("s", { textContent: money }))
          : el("div", { className: "price" }, el("span", { textContent: "Leave at" }), el("b", { textContent: money })),
        shown ? priceBar(item) : null,
        shown ? line(`${pounds(Math.round(market.mid))} is the middle of ${plural(market.n, "sale")}: ${market.of}`) : null,
        shown && market.trust === 1 ? line("Rough guide, as these sales cover many different items", "warn") : null),
      el("div", { className: "act" }, el("a", { className: "go", href: `https://www.vinted.co.uk/items/${encodeURIComponent(item.id)}`, target: "_blank", rel: "noopener", textContent: "View on Vinted" })),
      el("ul", { className: "reasons" }, ...item.why.map(why => el("li", { textContent: why }))),
      item.sold.length ? el("details", { className: "past" }, el("summary", { textContent: "See past sales like this one" }), Deals.saleList(item.sold)) : null);
  }

  function draw() {
    $("seller-result").hidden = !result;
    if (!result) return;
    const lists = { change: result.items.filter(item => item.do !== "keep"), keep: result.items.filter(item => item.do === "keep") };
    const size = item => Math.abs(item.to - item.price);
    lists.change.sort((a, b) => size(b) - size(a));
    lists.keep.sort((a, b) => b.fav - a.fav);
    $("seller-name").textContent = `@${result.seller}`;
    const count = action => result.items.filter(item => item.do === action).length;
    $("seller-sum").textContent = `${plural(result.items.length, "listing")} for sale. Raise ${count("raise")}, lower ${count("lower")}, leave ${count("keep")}.`
      + (result.read < result.total ? ` Only the first ${num(result.read)} of ${num(result.total)} were read.` : "")
      + ` Checked ${new Date(result.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}.`;
    $("seller-tabs").replaceChildren(...Object.entries(TABS).map(([name, label]) =>
      Deals.choiceButton(`${label} ${num(lists[name].length)}`, tab === name, () => {
        tab = name; draw();
        $("seller-tabs").children[Object.keys(TABS).indexOf(name)].focus();
      })));
    $("seller-list").replaceChildren(...lists[tab].map(row));
    $("seller-none").hidden = !!lists[tab].length;
    $("seller-none").textContent = tab === "change" ? "No prices need changing right now." : "Every listing has a suggested change.";
  }

  $("seller-form").addEventListener("submit", async event => {
    event.preventDefault();
    const seller = $("seller-find").value.trim();
    if (busy || !seller) return;
    busy = $("seller-go").disabled = true;
    say("Starting the check.");
    try {
      const got = await ask(seller);
      if (got.problem) warn(got.problem);
      else {
        result = got;
        tab = got.items.some(item => item.do !== "keep") ? "change" : "keep";
        try { localStorage.setItem("seller", JSON.stringify(got)); } catch { /* too big to keep, still shown */ }
        if (got.items.length) say(); else say(`@${got.seller} has nothing for sale right now.`);
        draw();
      }
    } catch (error) {
      if ([401, 403, 404].includes(error.status)) {
        warn("Your token can't start a check yet. ",
          el("a", { href: "https://github.com/settings/personal-access-tokens", target: "_blank", rel: "noopener", textContent: "Open your token on GitHub" }),
          ", press Edit, set Issues to \"Read and write\", and save. Then try again.");
      } else warn(error.message === "slow" ? "The check is taking too long. Try again in a few minutes." : "Can't reach GitHub. Check your connection and try again.");
    }
    busy = $("seller-go").disabled = false;
  });

  try { result = JSON.parse(localStorage.getItem("seller")); } catch { /* nothing kept */ }
  if (result) { $("seller-find").value = result.seller; draw(); }

  return { open(newLogin) { login = newLogin; } };
})();
