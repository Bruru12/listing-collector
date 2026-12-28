// The Prices page: type an item, see what it normally sells for.

const Prices = (() => {
  const CONDITIONS = ["Good", "Very good", "New without tags", "New with tags"];
  const CONDITION_WORDS = [
    [3, /\b(bnwt|new with (tags?|box)|with tags)\b/],
    [2, /\b(bnwot|new without tags?|without tags|brand new|unworn|never worn|new(?! (balance|york|era)))\b/],
    [1, /\b(very good|vgc|excellent)\b/],
    [0, /\bgood\b/],
  ];
  const SIZE_GROUPS = { "shoes 5.5 and under": "sizes 5.5 and under", "shoes 6 to 7.5": "sizes 6 to 7.5", "shoes 8 and up": "sizes 8 and up" };
  let data = null, current = null, turn = 0, login = null, loadedAt = 0;
  let files = {};

  const { pounds } = Deals;
  const day = (date, year) => new Date(date + "T12:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(year && { year: "numeric" }) });
  const nameOf = product => `${product.brand} ${product.name}`;
  const fetchPrices = file => github(`/contents/prices/${file}.json?ref=deals-data`, { ...login, raw: true });

  // Picks the size and condition out of what was typed, and leaves the item.
  function understand(typed) {
    let text = ` ${typed.toLowerCase().replace(/['’]/g, "")} `, condition = null, size = "";
    for (const [number, words] of CONDITION_WORDS) {
      if (words.test(text)) { condition = number; text = text.replace(words, " "); break; }
    }
    const found = text.match(/\b(?:uk|size|sz)\s*(?:uk|size)?\s*(\d{1,2}(?:\.5)?|xxs|xs|s|m|l|xl|xxl|small|medium|large)\b/)
      || text.match(/\b(w\d\d)\b/) || text.match(/\s(xxs|xs|s|m|l|xl|xxl|small|medium|large)\s*$/);
    if (found) {
      size = { small: "S", medium: "M", large: "L" }[found[1]] || found[1].toUpperCase();
      text = text.replace(found[0], " ");
    }
    text = text.replace(/\bam\s?(1|90|95|97)s?\b/g, " air max $1 ").replace(/\bt[\s-]shirt/g, " tshirt t shirt").replace(/\btns\b/g, " tn ");
    return { condition, size, words: [...new Set(text.match(/[a-z0-9.]+/g) || [])] };
  }

  const wordScore = (product, word) => Object.hasOwn(product.words, word) ? product.words[word] : undefined;

  function search(words) {
    return data.products.map(product => {
      let score = 0, hits = 0;
      words.forEach((word, i) => {
        let value = wordScore(product, word);
        if (value === undefined && /\ds$/.test(word)) value = wordScore(product, word.slice(0, -1));
        if (value === undefined && i === words.length - 1 && word.length > 1) { // still being typed
          const starts = Object.keys(product.words).filter(key => key.startsWith(word) && product.words[key] > 0);
          if (starts.length) value = Math.max(...starts.map(key => product.words[key])) * 0.8;
        }
        if (value) { score += value; if (value >= 1) hits++; }
      });
      return { product, score: score + (hits ? 0.12 * Math.log(product.total) : 0), hits };
    }).filter(result => result.hits && result.score > 0.8).sort((a, b) => b.score - a.score);
  }

  function fitSize(product, size) {
    if (!size || product.sizes.includes(size)) return size;
    if (!/^\d/.test(size) || product.shoes) return "";
    const women = product.sizes.find(name => {
      const range = name.match(/UK (\d+)-(\d+)/);
      return range && +size >= +range[1] && +size <= +range[2];
    });
    return women || product.sizes.find(name => name === `W${size}`) || "";
  }

  function message(text) {
    $("price-result").replaceChildren();
    $("price-message").hidden = false;
    $("price-message").textContent = text;
  }

  function choose(product, size, condition) {
    current = product;
    $("price-size").replaceChildren(new Option(product.shoes ? "Not sure" : "Any size", ""),
      ...product.sizes.map(name => new Option(product.shoes ? `UK ${name}` : name, name)));
    $("price-size").value = fitSize(product, size);
    if (condition != null) $("price-condition").value = condition;
    $("price-pick").hidden = false;
    for (const button of $("price-hits").children) button.setAttribute("aria-pressed", button.product === product);
    show();
  }

  function typed() {
    if (!data) return;
    const asked = understand($("price-find").value);
    let results = search(asked.words);
    const last = asked.words.at(-1);
    // "air max 95 9": a number at the end can be a shoe size.
    if (!asked.size && asked.words.length > 1 && /^\d{1,2}(\.5)?$/.test(last)) {
      const without = search(asked.words.slice(0, -1)), best = without[0]?.product;
      if (best?.shoes && best.sizes.includes(last) && !(wordScore(best, last) >= 2.4)) { results = without; asked.size = last; }
    }
    const best = results.filter(result => result.score > results[0].score * 0.55).slice(0, 6);
    $("price-hits").replaceChildren(...best.map(({ product }) => {
      const button = Deals.choiceButton(nameOf(product), false, () => {
        const now = understand($("price-find").value);
        choose(product, now.size || $("price-size").value, now.condition);
      });
      button.product = product;
      return button;
    }));
    if (!best.length) {
      current = null; turn++;
      $("price-pick").hidden = true;
      return message(asked.words.length
        ? `No match yet. This covers the ${data.products.length} products on your list, so try the brand and model, like "Barbour wax jacket".`
        : "Type an item above to see what it normally sells for.");
    }
    const same = best.find(result => result.product === current && result.score > results[0].score - 0.01);
    choose((same || best[0]).product, asked.size || (best[0].product === current ? $("price-size").value : ""), asked.condition ?? +$("price-condition").value);
  }

  function verdict(asking, { lo, mid, hi }) {
    const gap = Math.round((asking / mid - 1) * 100);
    if (asking < lo * 0.6) return `Very cheap: ${-gap}% below normal. Check it's genuine and has no faults.`;
    if (asking < lo) return `Cheap: ${-gap}% below the normal price.`;
    if (asking <= hi) return `A normal price${gap ? `, ${Math.abs(gap)}% ${gap < 0 ? "below" : "above"} the middle` : ""}.`;
    return `High: ${gap}% above the normal price.`;
  }

  async function show() {
    const product = current, mine = ++turn;
    if (!product) return;
    const size = $("price-size").value, condition = +$("price-condition").value;
    const price = product.cells[product.at[`${size}|${condition}`]];
    if (!price) return message(`Not enough past sales of ${nameOf(product)} in this condition to give a price. Try another condition.`);
    $("price-message").hidden = true;
    const { level, lo, mid, hi } = price;
    const sameCondition = /condition$/.test(level) && !/all conditions/.test(level);
    const exact = /exact size/.test(level), near = /size group/.test(level);
    const scope = `${num(price.n)} sales, ${exact ? `all in UK ${price.size.slice(5)}` : near ? SIZE_GROUPS[price.size] || price.size : "all sizes together"}, ${sameCondition ? CONDITIONS[condition].toLowerCase() : "any condition"}`;
    const doubts = [
      !sameCondition && "there are few sales in this condition, so all conditions are used",
      product.shoes && !exact && !near && (size ? "there are few sales near this size" : "shoe prices depend on size, so pick one"),
      price.n < 20 && "there are few sales",
      hi / lo > 1.8 && "prices vary a lot",
    ].filter(Boolean);

    const asking = parseFloat($("price-asking").value), asked = asking > 0;
    const most = Math.max(hi * 1.25, asked ? Math.min(asking, hi * 2) : 0) * 1.05;
    const at = value => `${Math.min(100, value / most * 100)}%`;
    const range = el("i"), middle = el("u"), dot = asked ? el("em") : null;
    range.style.left = at(lo);
    range.style.right = `calc(100% - ${at(hi)})`;
    middle.style.left = at(mid);
    if (dot) dot.style.left = at(asking);
    const bar = el("div", { className: "bar", role: "img" }, range, middle, dot);
    bar.setAttribute("aria-label", `Normal range ${pounds(Math.round(lo))} to ${pounds(Math.round(hi))}${asked ? `, asking ${pounds(asking)}` : ""}`);

    const behind = el("div", {}, el("p", { className: "dim", textContent: "Loading the sales" }));
    $("price-result").replaceChildren(
      el("h3", { textContent: nameOf(product) }),
      el("p", { className: "dim", textContent: [size && (product.shoes ? `UK ${size}` : `Size ${size}`), CONDITIONS[condition]].filter(Boolean).join(", ") }),
      el("p", { className: "big" }, el("b", { textContent: pounds(Math.round(mid)) }), " normally sells for"),
      el("p", { textContent: `Half of them sold for between ${pounds(Math.round(lo))} and ${pounds(Math.round(hi))}.` }),
      bar,
      ...(asked ? [el("p", { className: "verdict", textContent: verdict(asking, price) })] : []),
      el("p", { className: price.sure === 2 ? "" : "warn" }, el("b", { textContent: ["Very rough guide", "Rough guide", "Good guide"][price.sure] }),
        price.sure < 2 ? `: ${doubts.join(", and ") || "this covers many different items"}.` : "."),
      el("p", { className: "dim", textContent: `From ${scope}. Newest sold ${day(price.newest)}.` }),
      el("h3", { textContent: "Past sales behind this price" }), behind);

    try {
      const sales = await (files[product.file] ??= fetchPrices(product.file));
      if (mine !== turn) return;
      behind.replaceChildren(
        el("p", { className: "dim", textContent: `${price.n > price.ids.length ? `The newest ${price.ids.length} of ${num(price.n)}` : `All ${price.n}`}. Old listings may no longer open.` }),
        Deals.saleList(price.ids.filter(id => sales[id]).map(id => [id, ...sales[id]])));
    } catch {
      delete files[product.file];
      if (mine === turn) behind.firstChild.textContent = "The sales did not load. Change the size or condition to try again.";
    }
  }

  async function load() {
    loadedAt = Date.now();
    let fresh;
    try { fresh = await fetchPrices("index"); }
    catch {
      loadedAt = 0;
      if (!data) $("price-fresh").textContent = "The sold prices did not load. Open this page again to retry.";
      return;
    }
    if (data?.newest === fresh.newest && data.sales === fresh.sales) return;
    data = fresh;
    files = {};
    current = data.products.find(product => current && nameOf(product) === nameOf(current)) ?? null;
    $("price-fresh").textContent = `What ${num(data.products.length)} products really sell for, from ${num(data.sales)} confirmed sales.`;
    $("price-dates").textContent = `Sales run from ${day(data.oldest, true)} to ${day(data.newest, true)}. Newer ones take over as the sold checks find them.`;
    typed();
  }

  $("price-find").addEventListener("input", typed);
  for (const id of ["price-size", "price-condition", "price-asking"]) $(id).addEventListener("input", show);

  // Loaded when the page is first opened, then again if it's opened an hour later.
  return { open(newLogin) { login = newLogin; if (Date.now() - loadedAt > 60 * 60_000) load(); } };
})();
