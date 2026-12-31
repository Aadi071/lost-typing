import { afterAll, expect, test } from "vitest";
import { app, cleanUp, closedApp, DRAFT, LOGIN_PAGE, page, run } from "./fixture.js";

afterAll(cleanUp);
const config = { login: "login.mjs", problems: ["session-ends"] };

test("a draft that comes back after signing in again, and a form without one", async () => {
  // Nothing is left to go back to.
  const noWayBack = 'location.replace("/login")';
  const [kept, lost] = await Promise.all([page({ script: DRAFT }), page({ signedOut: noWayBack })].map(async (html) => run((await closedApp(html)).url, { config })));
  expect([kept!.results, kept!.code]).toEqual([{ Title: { "session-ends": "kept" } }, 0]);
  expect([lost!.results, lost!.code]).toEqual([{ Title: { "session-ends": "lost" } }, 1]);
});

test("an app that says that the session is gone, and leaves the form alone", async () => {
  const { url } = await closedApp(page({ signedOut: 'form.insertAdjacentHTML("afterend", "<p>Please sign in again.</p>")' }));
  expect((await run(url, { config })).results).toEqual({ Title: { "session-ends": "kept" } });
});

test("an app that forgets where the user was", async () => {
  const { url } = await closedApp(page({ script: DRAFT }), { after: "/other" });
  const { results, problem } = await run(url, { config });
  expect(results).toEqual({ Title: { "session-ends": "kept" } });
  expect(problem("session-ends").details).toEqual(["after signing in, the app goes to /other and not back to the form"]);
});

test("a session that is kept somewhere unexpected did not end, so nothing is known", async () => {
  const { url, writes } = await closedApp(page(), { cookie: "csrf" });
  const { code, problem } = await run(url, { config });
  expect([code, problem("session-ends").reason]).toEqual([2, "Save still worked after the session was removed (POST /api/save answered 200), so it did not really end"]);
  expect(writes().filter(({ path }) => path === "/api/save")).toHaveLength(1);
});

/** Signs in with a token that is stored in the browser. The page also holds it in memory. */
const tokenApp = (store: string, script: string) => app(
  page({ headers: "{ authorization: token }", script: `const token = ${store}; if (!token) location.href = "/login"; ${script}` }),
  ({ path, headers }) => {
    if (path === "/login") return { html: LOGIN_PAGE.replace("</form>", `</form><script>document.querySelector("form").onsubmit = (event) => { event.preventDefault(); ${store} = "Bearer abcdefgh"; location.href = "/edit"; };</script>`) };
    return path === "/api/save" && headers.authorization !== "Bearer abcdefgh" ? { status: 401 } : undefined;
  },
);

test("a token in the storage of the browser or of the tab, and in memory", async () => {
  const all = await Promise.all(["localStorage.token", "sessionStorage.token"].map(async (store) => run((await tokenApp(store, DRAFT)).url, { config })));
  for (const { results, form } of all) expect(results, JSON.stringify(form)).toEqual({ Title: { "session-ends": "kept" } });
});

test("the session and the draft in one place cannot be told apart", async () => {
  const { url } = await tokenApp("localStorage.token", 'form.addEventListener("input", () => { localStorage.token = "Bearer abcdefgh " + form.title.value; });');
  expect((await run(url, { config })).problem("session-ends").reason).toBe('the app keeps the session and the draft together in "token", so the session cannot be ended without losing the draft');
});

test("without a login script, or with one that does not work", async () => {
  const { url } = await closedApp(page());
  const [open, closed, broken, missing] = await Promise.all([
    app(page()).then((free) => run(free.url, { config: { problems: ["session-ends"] } })),
    run(url, { config: { problems: ["save-fails"] } }),
    run(url, { config, files: { "login.mjs": 'export default async (page) => { await page.goto("/login"); }' } }),
    run(url, { config: { ...config, login: "nothing.mjs" } }),
  ]);
  expect([open.code, open.problem("session-ends").status]).toEqual([0, "not-needed"]);
  expect([closed.code, closed.problem("save-fails").reason]).toEqual([2, 'the app asks to sign in on /login. Give a "login" script in the config file']);
  expect(broken.error).toBe("Signing in with login.mjs failed: the page still asks to sign in: /login");
  expect(missing.error).toContain("Could not load the login script nothing.mjs");
});
