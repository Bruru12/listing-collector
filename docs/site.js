// Moves between the pages, and starts everything once the others have loaded.

const PAGES = ["deals", "prices", "collector"];

function openPage() {
  const page = MINI ? "collector" : PAGES.find(name => location.hash === "#" + name) ?? "deals";
  for (const name of PAGES) $(name).hidden = name !== page;
  for (const link of document.querySelectorAll(".top a")) {
    if (link.hash === "#" + page) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  document.title = MINI ? "Collector" : { deals: "Deals", prices: "Price checker", collector: "Collector" }[page];
  if (page === "prices" && state.login) Prices.open(state.login);
  if (page === "collector") draw();
}

function startSite(login) {
  if (!MINI) Deals.start(login);
  openPage();
}

addEventListener("hashchange", () => { if (!MINI) { openPage(); scrollTo(0, 0); } });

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
