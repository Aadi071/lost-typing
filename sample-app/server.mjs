// A small app whose forms keep or lose what was typed, each in its own way. `start()` is used by the tests.
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

const field = (label, name, more = "") => `<p><label>${label} <input name="${name}" ${more}></label></p>`;
const long = (label, name) => `<p><label>${label}<br><textarea name="${name}" rows="4" cols="50"></textarea></label></p>`;

/** How most apps send a form today: with fetch, and an own answer to every kind of mistake. */
const SEND = `
  const form = document.querySelector("form");
  const say = (text) => { document.querySelector("output").textContent = text; };
  const texts = () => Object.fromEntries([...form.elements].filter((one) => one.name).map((one) => [one.name, one.type === "checkbox" ? one.checked : one.value]));
  const put = (values) => { for (const [name, value] of Object.entries(values)) { const one = form.elements[name]; if (one.type === "checkbox") one.checked = value; else one.value = value; } };
  const toLogin = () => { location.href = "/login?next=" + encodeURIComponent(location.pathname); };
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    say("Saving…");
    try {
      const answer = await fetch(form.dataset.api ?? "/api/save", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(texts()) });
      if (answer.status === 401) return onSignedOut();
      if (!answer.ok) throw new Error();
      onSaved();
      location.href = "/";
    } catch { onFailed(); }
  });
  let onSaved = () => {}, onSignedOut = toLogin, onFailed = () => say("Could not save. Please try again.");`;

const FORMS = {
  // The title is kept for this tab. Nobody thought of the body.
  "/articles/new": { button: "Publish", fields: field("Title", "title") + long("Body", "body"), script: `
    form.elements.title.value = sessionStorage.getItem("title") ?? "";
    form.addEventListener("input", () => sessionStorage.setItem("title", form.elements.title.value));` },
  // A form without JavaScript. After an error the text is back with the Back button. Without a connection, only Reload helps.
  "/contact": { isPublic: true, isPlain: true, button: "Send", fields: field("Your name", "name") + long("Message", "message") },
  // It throws everything away as soon as something goes wrong.
  "/tickets/new": { button: "Create ticket", fields: field("Subject", "subject") + long("What happened?", "description"), script: `
    onFailed = () => { form.reset(); say("Something went wrong."); };` },
  // A draft that comes back by itself, also after signing in again.
  "/notes/new": { button: "Save", fields: field("Title", "title") + long("Note", "note"), script: `
    put(JSON.parse(localStorage.getItem("note-draft") ?? "{}"));
    form.addEventListener("input", () => localStorage.setItem("note-draft", JSON.stringify(texts())));
    onSaved = () => localStorage.removeItem("note-draft");` },
  // A draft that has to be asked for.
  "/letters/new": { button: "Save", fields: field("To", "to") + long("Letter", "letter"), script: `
    const draft = localStorage.getItem("letter-draft");
    if (draft) {
      const button = Object.assign(document.createElement("button"), { type: "button", textContent: "Restore draft", onclick: () => put(JSON.parse(draft)) });
      form.before("You have an unsaved letter. ", button);
    }
    form.addEventListener("input", () => localStorage.setItem("letter-draft", JSON.stringify(texts())));` },
  // It does not keep anything, but it asks before somebody leaves.
  "/reviews/new": { button: "Save", fields: field("Product", "product") + long("Review", "review"), script: `
    let isDirty = false;
    form.addEventListener("input", () => { isDirty = true; });
    addEventListener("beforeunload", (event) => { if (isDirty) event.preventDefault(); });
    // The browser would bring the text back by itself after Refresh. An app that draws its forms does not get that help.
    form.autocomplete = "off"; addEventListener("unload", () => {});` },
  // The page needs a session, but the server forgot to ask for one when saving.
  "/polls/new": { api: "/api/open", button: "Save", fields: field("Question", "question") },
  // Every kind of field.
  "/profile": { button: "Save", fields: `${field("Name", "name")}${field("Email", "email", 'type="email" required')}${field("Birthday", "birthday", 'type="date" max="2020-01-01"')}${field("Team size", "size", 'type="number" min="1" max="50"')}
    <p><label>Country <select name="country"><option value="">Choose…</option><option value="in">India</option><option value="no">Norway</option><option value="pe">Peru</option></select></label></p>
    <fieldset><legend>Contact me by</legend><label><input type="radio" name="by" value="mail" checked> Mail</label> <label><input type="radio" name="by" value="phone"> Phone</label></fieldset>
    <p><label><input type="checkbox" name="news"> Send me news</label></p>${field("New password", "password", 'type="password"')}${long("About me", "about")}` },
};

const html = (title, body) => `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title><link rel="icon" href="data:,">
<nav><a href="/">Home</a> <a href="/logout">Sign out</a></nav><h1>${title}</h1>${body}</html>`;

export async function start(port = 0) {
  const sessions = new Set();
  /** Everything that was saved, for the tests. */
  const saved = [];
  const server = createServer(async (request, response) => {
    let sent = "";
    for await (const part of request) sent += part;
    const { pathname, searchParams } = new URL(request.url, "http://localhost");
    const session = /\bsession=(\w+)/.exec(request.headers.cookie ?? "")?.[1];
    const isIn = sessions.has(session);
    const answer = (status, body, headers = {}) => response.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers }).end(body);
    const goTo = (location, headers) => answer(303, "", { location, ...headers });

    if (pathname === "/login") {
      const next = searchParams.get("next") ?? "/";
      if (request.method === "GET") return answer(200, html("Sign in", `<form method="post">${field("Email", "email", 'type="email"')}${field("Password", "password", 'type="password"')}<button>Sign in</button></form>`));
      if (new URLSearchParams(sent).get("password") !== "secret") return goTo(request.url);
      const id = crypto.randomUUID().replaceAll("-", "");
      sessions.add(id);
      return goTo(/^\/\w/.test(next) ? next : "/", { "set-cookie": `session=${id}; HttpOnly; Path=/` });
    }
    if (pathname.startsWith("/api/") || request.method === "POST") {
      if (pathname === "/api/save" && !isIn) return answer(401, "{}", { "content-type": "application/json" });
      saved.push({ path: pathname, body: sent });
      return pathname.startsWith("/api/") ? answer(200, "{}", { "content-type": "application/json" }) : goTo("/");
    }
    if (pathname === "/") return answer(200, html("Home", `<ul>${Object.keys(FORMS).map((page) => `<li><a href="${page}">${page}</a></li>`).join("")}</ul>`));
    const form = FORMS[pathname];
    if (!form) return answer(404, html("Not found", ""));
    if (!form.isPublic && !isIn) return goTo(`/login?next=${encodeURIComponent(pathname)}`);
    return answer(200, html(pathname, `<form method="post" ${form.api ? `data-api="${form.api}"` : ""}>${form.fields}<button>${form.button}</button></form><output></output>${form.isPlain ? "" : `<script>${SEND}${form.script ?? ""}</script>`}`));
  });
  await new Promise((resolve) => server.listen(port, "localhost", resolve));
  return { url: `http://localhost:${server.address().port}`, saved, close: () => { server.closeAllConnections(); server.close(); } };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) console.log(`Sample app: ${(await start(4100)).url}`);
