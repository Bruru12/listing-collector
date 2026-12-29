// Connects to the data, and moves between the pages.

const PAGES = { deals: "Deals", prices: "Price checker", sellers: "Seller check" };
let login = null;

function show(id) {
  for (const name of ["connect", "site"]) $(name).hidden = name !== id;
}

function openPage() {
  const page = Object.keys(PAGES).find(name => location.hash === "#" + name) ?? "deals";
  for (const name of Object.keys(PAGES)) $(name).hidden = name !== page;
  for (const link of document.querySelectorAll(".top a")) {
    if (link.hash === "#" + page) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  document.title = PAGES[page];
  if (page === "prices" && login) Prices.open(login);
  if (page === "sellers" && login) Sellers.open(login);
}

async function start(tried) {
  await Deals.start(tried); // throws if the data can't be reached
  login = tried;
  show("site");
  openPage();
}

$("connect").addEventListener("submit", async event => {
  event.preventDefault();
  const tried = { repo: $("repo").value.trim(), token: $("token").value.trim() };
  $("connect-button").disabled = true;
  $("connect-error").textContent = "";
  try {
    if (!/^[\w.-]+\/[\w.-]+$/.test(tried.repo)) throw new GitHubError(404);
    await start(tried);
    localStorage.setItem("login", JSON.stringify(tried));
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

addEventListener("hashchange", () => { openPage(); scrollTo(0, 0); });
setInterval(() => { if (!document.hidden) Deals.refresh(); }, 45_000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) Deals.refresh(); });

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
