// Choices made on the Deals page. They're kept in this browser, and shared with
// the viewer's other devices through an issue in the storage repo, because the
// token isn't allowed to change the data itself.
//
// Both the choices and the deal reviews are JSON in the body of an issue, found
// by its label. Only the first line is read, as a tool may add a footer:
//   site-marks:   { item id: [choice, reason, brand, time in seconds] }
//   site-reviews: { item id: { verdict, why } }

const Sync = (() => {
  const KEEP = 1000, WEEK = 7 * 86400;
  const read = () => { try { return JSON.parse(localStorage.getItem("marks")) ?? {}; } catch { return {}; } };
  let marks = read(), login = null, waiting = null, saving = false, changed = () => {};
  const status = { problem: "" };

  async function call(path, options = {}) {
    const response = await fetch(`https://api.github.com/repos/${login.repo}${path}`, {
      cache: "no-store", ...options,
      headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${login.token}` },
    });
    if (!response.ok) throw Object.assign(new Error(), { status: response.status });
    return response.json();
  }

  async function issue(label) {
    const [found] = await call(`/issues?state=all&per_page=1&labels=${label}`);
    if (!found) throw Object.assign(new Error(), { status: 404 });
    return { number: found.number, data: JSON.parse(found.body?.split("\n")[0] || "{}") };
  }

  // The newest choice for each item wins. An empty choice means it was taken back.
  function merge(theirs) {
    const all = { ...theirs };
    for (const [id, mark] of Object.entries(marks)) if (!all[id] || mark[3] > all[id][3]) all[id] = mark;
    const old = Date.now() / 1000 - WEEK;
    return Object.fromEntries(Object.entries(all).filter(([, mark]) => mark[0] || mark[3] > old)
      .sort((a, b) => b[1][3] - a[1][3]).slice(0, KEEP));
  }

  const same = (a, b) => Object.keys(a).length === Object.keys(b).length
    && Object.keys(a).every(id => JSON.stringify(a[id]) === JSON.stringify(b[id]));

  async function sync() {
    if (!login) return;
    if (saving) { waiting ??= setTimeout(run, 1500); return; }
    saving = true;
    try {
      const { number, data } = await issue("site-marks");
      const all = merge(data);
      if (!same(all, data)) await call(`/issues/${number}`, { method: "PATCH", body: JSON.stringify({ body: JSON.stringify(all) }) });
      const mine = merge(all); // includes anything chosen while that was saving
      const news = !same(mine, marks);
      marks = mine;
      localStorage.setItem("marks", JSON.stringify(marks));
      const cleared = status.problem;
      status.problem = "";
      if (news || cleared) changed(news);
    } catch (error) {
      status.problem = [401, 403, 404].includes(error.status) ? "permission" : "offline";
      changed(false);
    }
    saving = false;
  }
  function run() { waiting = null; sync(); }

  return {
    status, sync,
    start(newLogin, onChange) { login = newLogin; changed = onChange; return sync(); },
    get: id => marks[id]?.[0] ? { choice: marks[id][0], why: marks[id][1], brand: marks[id][2] } : null,
    all: () => Object.values(marks).filter(mark => mark[0]).map(([choice, why, brand]) => ({ choice, why, brand })),
    set(id, choice, why, brand) {
      marks[id] = [choice, why, brand, Math.floor(Date.now() / 1000)];
      localStorage.setItem("marks", JSON.stringify(marks));
      clearTimeout(waiting);
      waiting = setTimeout(run, 1500);
    },
    reviews: () => issue("site-reviews").then(found => found.data),
  };
})();
