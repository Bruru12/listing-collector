// The dashboard. It asks GitHub two things: which workflow runs there have
// been (from this repo, which is public) and for stats.json (from the private
// storage repo, with the viewer's own token). See stats.py for what's in it.

const API = "https://api.github.com/repos/";

// This page's own repo, worked out from its address: owner.github.io/repo/
const CODE_REPO = location.hostname.endsWith(".github.io")
  ? location.hostname.split(".")[0] + "/" + location.pathname.split("/")[1]
  : localStorage.getItem("code-repo");

// Keep these in step with the cron lines in .github/workflows (UTC).
const JOBS = {
  scrape: {
    file: "scrape.yml", usual: 28,
    times: ["00:17", "03:17", "06:17", "09:17", "12:17", "15:17", "18:17", "21:17"],
  },
  check: { file: "check_sold.yml", times: ["02:43"], usual: 200 },
};

const REFRESH = 45_000;
const MINI = location.hash === "#mini";
const MINUTE = 60_000, DAY = 86_400_000;

const $ = id => document.getElementById(id);
const num = n => (n ?? 0).toLocaleString("en-GB");
const money = n => n == null ? "–" : "£" + n.toLocaleString("en-GB", { maximumFractionDigits: n < 100 ? 2 : 0 });
const clock = date => date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const dayName = text => new Date(text + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
const plural = (n, word) => `${num(n)} ${word}${n === 1 ? "" : "s"}`;

function length(ms) {
  const minutes = Math.max(0, Math.round(ms / MINUTE));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

// Everything shown goes in as text, never as HTML: titles are written by strangers.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(child => child != null));
  return node;
}

function svg(tag, attributes, text) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  if (text != null) node.textContent = text;
  return node;
}

function meter(share) {
  const bar = el("i", { className: "meter" });
  bar.style.width = `${Math.max(0, Math.min(1, share || 0)) * 100}%`;
  return bar;
}

// ---------------------------------------------------------------- data

class GitHubError extends Error {
  constructor(status) { super(`GitHub answered ${status}`); this.status = status; }
}

async function github(path, { repo = CODE_REPO, token, raw = false }) {
  const headers = { Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(API + repo + path, { headers, cache: "no-cache" });
  if (!response.ok) throw new GitHubError(response.status);
  return response.json();
}

const fetchStats = ({ repo, token }) => github("/contents/stats.json", { repo, token, raw: true });

async function fetchRuns({ token }) {
  const { workflow_runs } = await github("/actions/runs?per_page=50", { token });
  const runs = workflow_runs.flatMap(run => {
    const job = Object.keys(JOBS).find(name => run.path.endsWith("/" + JOBS[name].file));
    return job ? [{
      id: run.id, job, url: run.html_url, on: run.status !== "completed", result: run.conclusion,
      start: new Date(run.run_started_at), end: new Date(run.updated_at),
    }] : [];
  });
  const checking = runs.find(run => run.on && run.job === "check");
  if (checking) {
    const { jobs } = await github(`/actions/runs/${checking.id}/jobs`, { token });
    const parts = jobs.filter(job => job.name.startsWith("check"));
    checking.parts = [parts.filter(part => part.status === "completed").length, parts.length];
  }
  return runs;
}

// ---------------------------------------------------------------- jobs

function nextStart(job, now) {
  return JOBS[job].times.flatMap(time => [0, 1].map(day => {
    const [hour, minute] = time.split(":");
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + day, hour, minute));
  })).filter(date => date > now).sort((a, b) => a - b)[0];
}

// The start time that has just gone by, if GitHub hasn't started that run yet.
// It often runs late when it's busy.
function lateStart(job, mine, now) {
  const due = nextStart(job, new Date(now - 3 * 60 * MINUTE));
  return due < now && !mine.some(run => run.start >= due - MINUTE) ? due : null;
}

function usualLength(job, runs) {
  // Very short runs had nothing to do, so they say nothing about a normal one.
  const lengths = runs.filter(run => run.job === job && !run.on && run.result === "success")
    .map(run => run.end - run.start).filter(ms => ms > 5 * MINUTE).sort((a, b) => a - b);
  return lengths.length ? lengths[lengths.length >> 1] : JOBS[job].usual * MINUTE;
}

function jobState(job, runs, now) {
  const mine = runs.filter(run => run.job === job);
  const live = mine.find(run => run.on);
  const last = mine.find(run => !run.on);
  const usual = usualLength(job, runs);
  return { job, live, last, usual, next: nextStart(job, now), late: lateStart(job, mine, now),
           share: live ? Math.min(0.97, (now - live.start) / usual) : 0 };
}

function lastLine({ last }) {
  if (!last) return "No runs yet.";
  const day = last.end.toDateString() === new Date().toDateString() ? "" : ` on ${last.end.toLocaleDateString("en-GB", { weekday: "short" })}`;
  const how = last.result === "success" ? "finished fine" : last.result === "cancelled" ? "was cancelled" : "had a problem";
  return `Last one ${how} at ${clock(last.end)}${day}.`;
}

function drawJobs(states, now) {
  $("jobs").replaceChildren(...states.map(state => {
    const scrape = state.job === "scrape";
    const { live, last } = state;
    const title = live
      ? `${scrape ? "Scraping" : "Checking what sold"} now`
      : `${scrape ? "Scraper" : "Sold check"} is resting`;
    const parts = live?.parts?.[1] ? ` ${live.parts[0]} of ${live.parts[1]} parts done.` : "";
    const detail = live
      ? `Running for ${length(now - live.start)}, usually takes about ${length(state.usual)}.${parts}`
      : state.late ? `Due at ${clock(state.late)}. GitHub is starting it late, which is normal.`
      : `Next at ${clock(state.next)}, in ${length(state.next - now)}.`;
    const track = el("div", { className: "track" }, el("i"));
    track.firstChild.style.width = `${state.share * 100}%`;
    const failed = last && !["success", "cancelled"].includes(last.result);
    return el("div", { className: `job ${state.job}${live ? " on" : ""}` },
      el("strong", { textContent: title }),
      live ? track : null,
      el("p", { textContent: detail }),
      MINI ? null : el("p", { className: failed ? "bad" : "dim", textContent: lastLine(state) }));
  }));
}

function drawDial(states, runs, now) {
  // A 24-hour clock in local time, midnight at the top.
  const at = (date, radius) => {
    const angle = (date.getHours() + date.getMinutes() / 60) / 24 * 2 * Math.PI;
    return [200 + radius * Math.sin(angle), 200 - radius * Math.cos(angle)];
  };
  const arc = (from, to, radius) => {
    const long = to - from > DAY / 2 ? 1 : 0;
    return `M${at(from, radius)}A${radius} ${radius} 0 ${long} 1 ${at(to, radius)}`;
  };
  const colour = { scrape: "var(--glow)", check: "var(--warm)" };
  const radius = { scrape: 168, check: 146 };
  const picture = svg("svg", { viewBox: "0 0 400 400", role: "img" });
  const live = states.find(state => state.live);
  picture.append(svg("title", {}, "A 24-hour clock showing today's runs and the next ones"));

  for (const state of states) {
    const r = radius[state.job];
    picture.append(svg("circle", { cx: 200, cy: 200, r, fill: "none", stroke: "var(--line)", "stroke-width": 10 }));
    for (const time of JOBS[state.job].times) {
      const [hour, minute] = time.split(":");
      const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, minute));
      picture.append(svg("path", { d: arc(start, new Date(+start + state.usual), r), fill: "none",
        stroke: colour[state.job], "stroke-width": 10, opacity: 0.22 }));
    }
  }
  for (const run of runs) {
    const end = run.on ? now : run.end;
    if (now - end > DAY - 3 * 60 * MINUTE) continue;
    const bad = !run.on && !["success", "cancelled"].includes(run.result);
    picture.append(svg("path", {
      d: arc(run.start, new Date(Math.max(+end, +run.start + 5 * MINUTE)), radius[run.job]), fill: "none",
      stroke: bad ? "var(--bad)" : colour[run.job], "stroke-width": 10,
    }));
  }
  for (let hour = 0; hour < 24; hour++) {
    const date = new Date(now); date.setHours(hour, 0);
    const [x1, y1] = at(date, 181), [x2, y2] = at(date, hour % 6 ? 185 : 190);
    picture.append(svg("line", { x1, y1, x2, y2, stroke: "var(--dim)", "stroke-width": 1.5, opacity: 0.6 }));
    if (hour % 6 === 0) {
      const [x, y] = at(date, 206);
      picture.append(svg("text", { class: "hour", x, y: y + 5 }, String(hour).padStart(2, "0")));
    }
  }
  const [hx, hy] = at(now, 130), [tx, ty] = at(now, 178);
  picture.append(svg("line", { x1: hx, y1: hy, x2: tx, y2: ty, stroke: "var(--ink)", "stroke-width": 3, "stroke-linecap": "round" }));

  picture.append(svg("circle", { cx: 200, cy: 200, r: 116, fill: "none", stroke: "var(--line)", "stroke-width": 2 }));
  if (live) {
    picture.append(svg("circle", { class: "spin", cx: 200, cy: 200, r: 116, fill: "none",
      stroke: colour[live.job], "stroke-width": 4, "stroke-linecap": "round", "stroke-dasharray": "150 579" }));
  }
  const soonest = [...states].sort((a, b) => a.next - b.next)[0];
  const [top, middle, bottom] = live
    ? [live.job === "scrape" ? "Scraping" : "Checking sales", length(now - live.live.start), "so far"]
    : [soonest.job === "scrape" ? "Next scrape in" : "Next sold check in", length(soonest.next - now), `at ${clock(soonest.next)}`];
  picture.append(
    svg("text", { x: 200, y: 164, "font-size": 19 }, top),
    svg("text", { x: 200, y: 218, "font-size": 46, "font-weight": 600 }, middle),
    svg("text", { x: 200, y: 249, "font-size": 17 }, bottom));
  $("dial").replaceChildren(picture);
}

// ---------------------------------------------------------------- numbers

function drawTotals(stats) {
  const following = stats.batches.reduce((a, b) => a + b, 0);
  $("totals").replaceChildren(...[
    ["Listings saved", stats.listings],
    ["Last 24 hours", stats.listings_24h],
    ["Price changes", stats.price_changes],
    ["Being followed", following],
    ["Sold", stats.ended.sold],
    ["Pages checked", stats.checks],
  ].map(([label, value]) => el("div", {}, el("dt", { textContent: label }), el("dd", { textContent: num(value) }))));
}

function drawFlow(stats) {
  const step = (name, count, note, kind = "") =>
    el("li", { className: kind }, el("span", { textContent: name }), el("b", { textContent: num(count) }), el("small", { textContent: note }));
  const [one, two, three, four] = stats.batches;
  $("flow").replaceChildren(
    step("Batch 1", one, "New, checked at 3 days"),
    step("Batch 2", two, "Checked at 7 days"),
    step("Batch 3", three, "Checked at 14 days"),
    step("Batch 4", four, "Checked every week"),
    step("Sold", stats.ended.sold, stats.days_to_sell == null ? "None yet" : `Usually within ${plural(stats.days_to_sell, "day")}`, "end sold"),
    step("Deleted", stats.ended.deleted, "Taken off Vinted", "end"),
    step("Dead", stats.ended.dead, "Unsold after 7 weeks", "end"));
  const unreadable = stats.ended.unreadable ? ` ${plural(stats.ended.unreadable, "listing")} couldn't be read.` : "";
  $("flow-note").textContent = (stats.next_check == null
    ? "Nothing is being followed yet. The first listings are picked in the next daily sold check."
    : stats.due_now ? `${plural(stats.due_now, "listing")} waiting to be checked.`
    : `All checks are up to date. The next ones are due on ${dayName(stats.next_check)}.`) + unreadable;
}

const COLUMNS = [
  ["name", "Brand", value => value],
  ["listings", "Listings", num],
  ["listings_24h", "Last 24h", num],
  ["asking", "Typical asking price", money],
  ["followed", "Followed", num],
  ["sold", "Sold", num],
  ["sold_price", "Typical sold price", money],
];
const view = { sort: "listings", down: true, all: false, find: "" };

// How much of the month's free minutes are gone, and where the pace leads. The
// pace is the average of the last 7 full days, or however many there are.
function minutesPace({ limit, at, days }) {
  const DAYS = 30.4, now = new Date(at), today = at.slice(0, 10), month = at.slice(0, 7);
  const total = day => Object.values(days[day] ?? {}).reduce((a, b) => a + b, 0);
  const used = Object.keys(days).filter(day => day.startsWith(month)).reduce((sum, day) => sum + total(day), 0);
  const back = n => new Date(now - n * DAY).toISOString().slice(0, 10);
  // The first day on record is left out, as it was only part of a day.
  const first = Object.keys(days)[0];
  const full = [1, 2, 3, 4, 5, 6, 7].map(back).filter(day => day > first && day < today);
  const pace = full.length ? full.reduce((sum, day) => sum + total(day), 0) / full.length : null;
  const reset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const end = pace == null ? null : used + pace * (reset - now) / DAY;
  const runsOut = end > limit ? new Date(+now + Math.max(0, limit - used) / pace * DAY) : null;
  const by = {};
  for (const day of Object.keys(days).filter(name => name.startsWith(month)))
    for (const [name, minutes] of Object.entries(days[day])) by[name] = (by[name] ?? 0) + minutes;
  return { limit, used, pace, end, reset, runsOut, month: pace == null ? null : pace * DAYS, over: full.length,
           by: Object.entries(by).sort((a, b) => b[1] - a[1]) };
}

function minutesVerdict({ limit, used, month, runsOut }) {
  const date = day => day.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
  if (used >= limit) return ["bad", "You've used all of this month's free minutes."];
  if (runsOut) return ["bad", `Heading over: the free minutes would run out around ${date(runsOut)}.`];
  if (month > limit) return ["bad", "Fine this month, but this pace is too fast for a full month."];
  if (month > limit * 0.85) return ["close", "Within the limit, but with little to spare over a full month."];
  return ["", "Well within the limit."];
}

function drawMinutes() {
  $("minutes").hidden = !state.minutes;
  if (!state.minutes) return;
  const pace = minutesPace(state.minutes), [level, words] = minutesVerdict(pace);
  const { limit, used, end, month, reset, over, by } = pace;
  const date = reset.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
  $("minutes").className = level;
  $("minutes-verdict").textContent = words;
  const share = value => `${Math.min(100, value / limit * 100)}%`;
  $("minutes-bar").querySelector("i").style.width = share(used);
  $("minutes-bar").querySelector("u").style.width = share(end ?? used);
  $("minutes-used").textContent = `${num(used)} of ${num(limit)} free minutes used this month. They start again on ${date}.`
    + (month == null ? "" : ` At the pace of the last ${over === 1 ? "full day" : `${over} full days`}, a whole month would use about ${num(Math.round(month / 10) * 10)}.`);
  $("minutes-list").replaceChildren(...by.map(([name, minutes]) =>
    el("li", {}, el("span", { textContent: name }), el("b", { textContent: `${num(minutes)} min` }))));
  $("minutes-note").textContent = `Counted ${clock(new Date(state.minutes.at))} on ${dayName(state.minutes.at.slice(0, 10))} from how long each run took, so GitHub's own figure can differ a little. Scrapes and sold checks are free and don't count.`;
}

function drawBrands(stats) {
  $("brands").tHead.rows[0].replaceChildren(...COLUMNS.map(([key, label]) => {
    const button = el("button", { type: "button", textContent: label });
    button.addEventListener("click", () => {
      view.down = view.sort === key ? !view.down : key !== "name";
      view.sort = key;
      drawBrands(stats);
      $("brands").tHead.rows[0].cells[COLUMNS.findIndex(column => column[0] === key)].firstChild.focus();
    });
    const cell = el("th", { scope: "col" }, button);
    if (view.sort === key) cell.setAttribute("aria-sort", view.down ? "descending" : "ascending");
    return cell;
  }));
  const most = Math.max(1, ...stats.brands.map(brand => brand.listings));
  const found = stats.brands.filter(brand => brand.name.toLowerCase().includes(view.find.toLowerCase()));
  found.sort((a, b) => {
    const [x, y] = [a[view.sort], b[view.sort]];
    if (x == null || y == null) return (x == null) - (y == null); // unknown always last
    return (typeof x === "string" ? x.localeCompare(y) : x - y) * (view.down ? -1 : 1);
  });
  const shown = view.all || view.find ? found : found.slice(0, 15);
  $("brands").tBodies[0].replaceChildren(...shown.map(brand => el("tr", {}, ...COLUMNS.map(([key, , format]) => {
    const cell = el("td", { textContent: format(brand[key]) });
    if (key === "name") cell.append(meter(brand.listings / most));
    return cell;
  }))));
  $("more").hidden = !!view.find || found.length <= 15;
  $("more").textContent = view.all ? "Show the top 15" : `Show all ${found.length} brands`;
}

function drawRest(stats, runs) {
  $("days").tBodies[0].replaceChildren(...stats.days.slice(-10).reverse().map(day => el("tr", {},
    el("td", { textContent: dayName(day.day) }), ...["new", "checked", "sold"].map(key => el("td", { textContent: num(day[key]) })))));

  const types = Object.entries(stats.item_types).slice(0, 10);
  $("types").replaceChildren(...types.map(([name, count]) => el("li", {},
    el("span", { textContent: { tshirt: "T-shirt", quarter_zip: "Quarter zip", other: "Not clear from the title" }[name] ?? name[0].toUpperCase() + name.slice(1) }),
    el("span", { textContent: num(count) }), meter(count / types[0][1]))));

  $("sold").replaceChildren(...stats.last_sold.slice(0, 8).map(item => el("li", {},
    el("a", { href: `https://www.vinted.co.uk/items/${encodeURIComponent(item.item_id)}`, target: "_blank", rel: "noopener", textContent: item.title || "No title" }),
    el("b", { textContent: money(Number(item.final_price)) }),
    el("small", { textContent: [item.brand, item.size, item.condition].filter(Boolean).join(", ") }),
    el("small", { textContent: `within ${plural(Number(item.days_max), "day")}` }))));
  if (!stats.last_sold.length) $("sold").append(el("p", { className: "dim", textContent: "Nothing yet. The first check happens 3 days after a listing is saved." }));

  $("runs").replaceChildren(...runs.slice(0, 8).map(run => {
    // A scrape's data is stamped when Python starts, a minute or so into the run.
    const data = run.job === "scrape" && stats.runs.find(row => {
      const gap = new Date(row.started_at) - run.start;
      return gap >= 0 && gap < 10 * MINUTE;
    });
    const result = run.on ? "Running" : run.result === "success" ? "Fine" : run.result === "cancelled" ? "Cancelled" : "Problem";
    return el("li", {},
      el("a", { href: run.url, target: "_blank", rel: "noopener", textContent: run.job === "scrape" ? "Scrape" : "Sold check" }),
      el("b", { className: result === "Problem" ? "bad" : "", textContent: result }),
      el("small", { textContent: `${run.start.toLocaleDateString("en-GB", { weekday: "short" })} ${clock(run.start)}, ${length((run.on ? new Date() : run.end) - run.start)}` }),
      el("small", { textContent: data ? `${num(data.new)} new` : "" }));
  }));
}

// Reads the brief out loud. The natural voices are made in the browser by
// voice/worker.js, after one download of about 108 MB. The browser's own voices
// are the fallback, and differ from one computer to the next.
const NATURAL = { bm_lewis: "Lewis", bm_george: "George", bm_fable: "Fable", bm_daniel: "Daniel" };
const PAUSE = 0.2;

let clip = null;      // the newest natural reading, finished or still being made
let worker = null;
let playing = null;   // { stop } while something is being read out

const sentencesOf = text => text.split(/(?<=[.!?]) /);
const chosenVoice = () => $("voice").value;

function drawVoices() {
  const english = speechSynthesis.getVoices().filter(voice => /^en\b/i.test(voice.lang));
  const british = voice => /^en[-_]GB/i.test(voice.lang);
  const plain = list => list.map(voice => [voice.voiceURI,
    voice.name.replace(/^Microsoft /, "").replace(/ - English.*$/, "") + (voice.localService ? "" : " (online)")]);
  const saved = localStorage.getItem("voice");
  const groups = [
    ["Natural", Object.entries(NATURAL)],
    ["Your browser's, British", plain(english.filter(british))],
    ["Your browser's, other", plain(english.filter(voice => !british(voice)))],
  ].filter(([, list]) => list.length);
  $("voice").replaceChildren(...groups.map(([label, list]) => {
    const element = document.createElement("optgroup");
    element.label = label;
    element.append(...list.map(([value, name]) => new Option(name, value)));
    return element;
  }));
  $("voice").value = groups.some(([, list]) => list.some(([value]) => value === saved)) ? saved : "bm_lewis";
}

function drawBrief(progress) {
  $("brief").textContent = !playing ? "Brief me"
    : playing.speaking ? "Stop"
    : progress ? `Getting voice ${Math.round(progress * 100)}%` : "One moment";
}

// Starts making a natural reading, unless it's the one already made.
function prepare(text, voice) {
  const key = voice + text;
  if (clip?.key === key && !clip.error) return clip;
  clip = { key, id: (clip?.id ?? 0) + 1, text, sentences: sentencesOf(text), parts: [], took: 0, done: false, error: null, changed() {} };
  if (!worker) {
    worker = new Worker("voice/worker.js", { type: "module" });
    worker.onmessage = ({ data }) => hear(data);
    worker.onerror = () => hear({ id: clip.id, error: "The voice couldn't start." });
  }
  worker.postMessage({ id: clip.id, voice, sentences: clip.sentences });
  return clip;
}

function hear({ id, progress, samples, rate, took, last, error }) {
  if (id !== clip.id) return;
  if (progress) return drawBrief(progress);
  if (samples) {
    clip.parts.push({ samples, rate, seconds: samples.length / rate });
    clip.took += took;
    clip.done = last;
    drawBrief();
    localStorage.setItem("voice-ready", "yes");
  }
  clip.error = error ?? null;
  // The model takes a few hundred MB of memory, so it isn't kept between uses.
  if (last || error) { worker.terminate(); worker = null; }
  clip.changed();
}

// Whether enough is ready to read to the end without stopping to wait.
function canStart({ sentences, parts, took, done }) {
  if (done || !parts.length) return done;
  const ready = parts.reduce((sum, part) => sum + part.seconds, 0);
  const perLetter = ready / sentences.slice(0, parts.length).join("").length;
  let made = 0, read = ready;
  for (const sentence of sentences.slice(parts.length)) {
    made += sentence.length * perLetter * (took / ready) * 1.15;
    if (made > read) return false;
    read += sentence.length * perLetter;
  }
  return true;
}

function sayNaturally(text, voice) {
  const audio = new AudioContext();
  const reading = prepare(text, voice);
  let next = 0, at = 0;
  const me = playing = { speaking: false, stop() { audio.close(); reading.changed = () => {}; playing = null; drawBrief(); } };
  reading.changed = () => {
    if (reading.error) {
      me.stop();
      return sayPlainly(text, null);
    }
    if (!me.speaking && !canStart(reading)) return;
    me.speaking = true;
    drawBrief();
    for (; next < reading.parts.length; next++) {
      const { samples, rate, seconds } = reading.parts[next];
      const buffer = audio.createBuffer(1, samples.length, rate);
      buffer.copyToChannel(samples, 0);
      const source = audio.createBufferSource();
      source.buffer = buffer;
      source.connect(audio.destination);
      at = Math.max(at, audio.currentTime + 0.05);
      source.start(at);
      at += seconds + PAUSE;
      if (next === reading.sentences.length - 1) source.onended = () => playing === me && me.stop();
    }
  };
  drawBrief();
  reading.changed();
}

// Chrome cuts its online voices off after about 15 seconds, so each sentence is
// spoken separately.
function sayPlainly(text, name) {
  const all = speechSynthesis.getVoices();
  const voice = all.find(voice => voice.voiceURI === name) ?? all.find(voice => /^en[-_]GB/i.test(voice.lang)) ?? null;
  const me = playing = { speaking: true, stop() { playing = null; speechSynthesis.cancel(); drawBrief(); } };
  const sentences = sentencesOf(text);
  sentences.forEach((sentence, i) => {
    const speech = new SpeechSynthesisUtterance(sentence);
    speech.voice = voice;
    speech.lang = voice?.lang ?? "en-GB";
    if (i === sentences.length - 1) speech.onend = () => playing === me && me.stop();
    speechSynthesis.speak(speech);
  });
  drawBrief();
}

function say(text) {
  playing?.stop();
  const voice = chosenVoice();
  if (voice in NATURAL) sayNaturally(text, voice);
  else sayPlainly(text, voice);
}

const currentBriefing = () => {
  const now = new Date();
  return briefing(state.stats, Object.keys(JOBS).map(job => jobState(job, state.runs, now)));
};

// Once the natural voice has been downloaded, the next brief is made ahead of
// time, so it starts as soon as it's asked for.
function getReady() {
  if (MINI || document.hidden || playing || !localStorage.getItem("voice-ready")) return;
  if (chosenVoice() in NATURAL) prepare(currentBriefing(), chosenVoice());
}

function briefing(stats, states) {
  const hour = new Date().getHours();
  const live = states.filter(state => state.live).map(state => state.job === "scrape" ? "a scrape is running" : "a sold check is running");
  const problem = states.filter(state => state.last && !["success", "cancelled"].includes(state.last.result));
  const following = stats.batches.reduce((a, b) => a + b, 0);
  const top = [...stats.brands].sort((a, b) => b.listings_24h - a.listings_24h)[0];
  return [
    `Good ${hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening"}.`,
    `You have ${num(stats.listings)} listings, with ${num(stats.listings_24h)} added in the last 24 hours.`,
    top?.listings_24h ? `${top.name} added the most, with ${num(top.listings_24h)}.` : "",
    following ? `${num(following)} are being followed, and ${num(stats.ended.sold)} have sold so far.` : "Nothing is being followed yet.",
    live.length ? `Right now ${live.join(" and ")}.` : `Nothing is running right now. The next scrape is at ${states[0].next.toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true })}.`,
    state.minutes && minutesVerdict(minutesPace(state.minutes))[0] === "bad" ? `Your GitHub minutes need a look. ${minutesVerdict(minutesPace(state.minutes))[1]}` : "",
    ...problem.map(state => `The last ${state.job === "scrape" ? "scrape" : "sold check"} had a problem.`),
  ].filter(Boolean).join(" ");
}

// ---------------------------------------------------------------- page

const state = { login: null, stats: null, runs: [], problem: "", loadedAt: null };

function draw() {
  if (!state.stats) return;
  const now = new Date();
  const states = Object.keys(JOBS).map(job => jobState(job, state.runs, now));
  drawDial(states, state.runs, now);
  drawJobs(states, now);
  drawTotals(state.stats);
  $("fresh").className = state.problem ? "bad" : "";
  $("fresh").textContent = state.problem
    || `Numbers from ${clock(new Date(state.stats.updated_at))} on ${dayName(state.stats.updated_at.slice(0, 10))}, after the last finished run.`;
  getReady();
}

function drawAll() {
  draw();
  if (MINI) return;
  drawFlow(state.stats);
  drawMinutes();
  drawBrands(state.stats);
  drawRest(state.stats, state.runs);
}

// Saved after each deal check, so there's no need to ask for it every time.
async function fetchMinutes({ repo, token }) {
  if (Date.now() - (state.minutesAt ?? 0) < 10 * MINUTE) return;
  state.minutesAt = Date.now();
  state.minutes = await github("/contents/minutes.json?ref=deals-data", { repo, token, raw: true });
}

async function load() {
  fetchMinutes(state.login).then(() => { if (state.stats && !MINI) drawMinutes(); }, () => { state.minutesAt = 0; });
  // One can fail without the other, so show whatever did arrive.
  const [stats, runs] = await Promise.allSettled([fetchStats(state.login), fetchRuns(state.login)]);
  if (stats.status === "fulfilled") state.stats = stats.value;
  if (runs.status === "fulfilled") state.runs = runs.value;
  const failed = [stats, runs].find(result => result.status === "rejected")?.reason;
  state.problem = !failed ? ""
    : failed.status === 401 ? "GitHub no longer accepts your token. Disconnect, then connect with a new one."
    : failed.status === 403 || failed.status === 429 ? "GitHub is limiting requests. This will catch up by itself."
    : "Can't reach GitHub right now, so this may be out of date.";
  if (failed && !state.stats) throw failed;
}

function show(id) {
  for (const name of ["connect", "dashboard"]) $(name).hidden = name !== id;
}

function connectError(error) {
  return error.status === 401 ? "GitHub doesn't recognise that token. Check that you copied all of it."
    : error.status === 404 ? "Can't find the numbers. Check the repo name, and that the token was given access to that repo."
    : error.status === 403 ? "That token isn't allowed to read the repo. Contents needs to be set to Read-only."
    : "Can't reach GitHub. Check your connection and try again.";
}

let timer;
async function start(login) {
  state.login = login;
  await load();
  show("dashboard");
  drawAll();
  clearInterval(timer);
  timer = setInterval(async () => {
    if (document.hidden && !MINI) return draw();
    await load().catch(() => {});
    drawAll();
  }, REFRESH);
}

$("connect").addEventListener("submit", async event => {
  event.preventDefault();
  const login = { repo: $("repo").value.trim(), token: $("token").value.trim() };
  $("connect-button").disabled = true;
  $("connect-error").textContent = "";
  try {
    if (!/^[\w.-]+\/[\w.-]+$/.test(login.repo)) throw new GitHubError(404);
    await start(login);
    localStorage.setItem("login", JSON.stringify(login));
    $("token").value = "";
  } catch (error) {
    $("connect-error").textContent = connectError(error);
  }
  $("connect-button").disabled = false;
});

$("leave").addEventListener("click", () => {
  localStorage.removeItem("login");
  location.reload();
});

$("find").addEventListener("input", () => { view.find = $("find").value.trim(); drawBrands(state.stats); });
$("more").addEventListener("click", () => { view.all = !view.all; drawBrands(state.stats); });

$("brief").addEventListener("click", () => playing ? playing.stop() : say(currentBriefing()));

$("voice").addEventListener("change", () => {
  localStorage.setItem("voice", chosenVoice());
  say("This is how I'll sound from now on.");
});
speechSynthesis.addEventListener("voiceschanged", drawVoices);
drawVoices();

$("pop").addEventListener("click", async () => {
  const url = location.href.split("#")[0] + "#mini";
  // Chrome and Edge can keep this one on top of other windows.
  if (window.documentPictureInPicture) {
    const small = await documentPictureInPicture.requestWindow({ width: 340, height: 590 });
    const frame = small.document.createElement("iframe");
    frame.src = url;
    frame.title = "Collector";
    Object.assign(frame.style, { position: "fixed", inset: 0, width: "100%", height: "100%", border: 0 });
    small.document.body.style.margin = 0;
    small.document.body.append(frame);
  } else {
    window.open(url, "collector-mini", "popup,width=340,height=590");
  }
});

document.addEventListener("visibilitychange", async () => {
  if (document.hidden || !state.stats) return;
  await load().catch(() => {});
  drawAll();
});

document.documentElement.classList.toggle("mini", MINI);
const saved = JSON.parse(localStorage.getItem("login") ?? "null");
if (!saved) {
  show("connect");
} else {
  start(saved).catch(error => {
    show("connect");
    $("repo").value = saved.repo;
    $("connect-error").textContent = connectError(error);
  });
}
