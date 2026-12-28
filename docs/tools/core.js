// Helpers shared by the pages.

const API = "https://api.github.com/repos/";

const $ = id => document.getElementById(id);
const num = n => (n ?? 0).toLocaleString("en-GB");
const plural = (n, word) => `${num(n)} ${word}${n === 1 ? "" : "s"}`;

// Everything shown goes in as text, never as HTML: titles are written by strangers.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(child => child != null));
  return node;
}

class GitHubError extends Error {
  constructor(status) { super(`GitHub answered ${status}`); this.status = status; }
}

async function github(path, { repo, token, raw = false }) {
  const headers = { Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(API + repo + path, { headers, cache: "no-cache" });
  if (!response.ok) throw new GitHubError(response.status);
  return response.json();
}

function connectError(error) {
  return error.status === 401 ? "GitHub doesn't recognise that token. Check that you copied all of it."
    : error.status === 404 ? "Can't find the deals. Check the repo name, and that the token was given access to that repo."
    : error.status === 403 ? "That token isn't allowed to read the repo. Contents needs to be set to Read-only."
    : "Can't reach GitHub. Check your connection and try again.";
}
