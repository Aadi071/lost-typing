import type { Browser, BrowserContext, BrowserContextOptions, Page } from "@playwright/test";
import { protect } from "./guard.js";
import { SetupError, Unchecked } from "./types.js";
import { TOKEN_HEADER, type Watcher } from "./watch.js";

export type LoginScript = (page: Page) => Promise<void>;
type State = Awaited<ReturnType<BrowserContext["storageState"]>>;

/** Everything that signing in left in the browser. */
export interface Session {
  state: State;
  /** What is stored for one tab. Playwright does not keep it. */
  tab: { origin: string; items: [string, string][] };
  /** Pages on which the script typed something. */
  loginPages: ReadonlySet<string>;
}

const LOGIN_PATH = /(^|\/)(log-?in|log_in|sign-?in|sign_in|sso)(\/|\.\w+$|$)/i;
/** It does not say who somebody is, and it often lives longer than the session. */
const KEPT_COOKIES = /csrf|xsrf/i;
const MARK = "lost-typing";
/** Something shorter can be in a stored value by chance. */
const SHORTEST_TOKEN = 8;

const pathOf = (url: URL): string => url.origin + url.pathname;
export const isLoginUrl = (url: URL, session: Session | undefined): boolean => LOGIN_PATH.test(url.pathname) || (session?.loginPages.has(pathOf(url)) ?? false);
export const asksForPassword = (page: Page): Promise<boolean> => page.locator("input[type=password]").filter({ visible: true }).count().then((count) => count > 0, () => false);

/** Some values in IndexedDB cannot be read, such as keys. Then only the rest is kept. */
const stateOf = (context: BrowserContext): Promise<State> => context.storageState({ indexedDB: true }).catch(() => context.storageState());

/** Sign in with the script of the user, in a new window. */
export async function signIn(browser: Browser, settings: BrowserContextOptions, script: LoginScript, name: string, allowHosts: readonly string[], timeout: number): Promise<Session> {
  const context = await browser.newContext(settings);
  try {
    await protect(context, allowHosts);
    const loginPages = new Set<string>();
    await context.exposeBinding("lostTypingLogin", (_, address: string) => void loginPages.add(address));
    await context.addInitScript(() => addEventListener("input", () => (window as unknown as { lostTypingLogin(address: string): void }).lostTypingLogin(location.origin + location.pathname), true));
    const page = await context.newPage();
    page.setDefaultTimeout(timeout);
    await script(page);
    // The script can end right after pressing the button. The answer has to arrive first.
    const isThere = async (): Promise<boolean> => !loginPages.has(pathOf(new URL(page.url()))) && !(await asksForPassword(page));
    if (page.url() !== "about:blank" && !(await steady(page, isThere, timeout))) throw new Error(`the page still asks to sign in: ${new URL(page.url()).pathname}`);
    await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => {});
    loginPages.delete(pathOf(new URL(page.url())));
    const items = await page.evaluate(() => Object.entries({ ...sessionStorage })).catch(() => []);
    return { state: await stateOf(context), tab: { origin: new URL(page.url()).origin, items }, loginPages };
  } catch (error) {
    throw new SetupError(`Signing in with ${name} failed: ${(error as Error).message}`);
  } finally {
    await context.close();
  }
}

/** Wait until something is true, and stays true for a moment. */
async function steady(page: Page, isTrue: () => Promise<boolean>, timeout: number): Promise<boolean> {
  const end = Date.now() + timeout;
  for (let since: number | undefined; Date.now() < end; await page.waitForTimeout(100)) {
    since = (await isTrue()) ? since ?? Date.now() : undefined;
    if (since !== undefined && Date.now() - since >= 500) return true;
  }
  return false;
}

/** Give a new window what the tab had stored after signing in. Only once, so that it can be taken away again. */
export async function restoreTab(context: BrowserContext, { tab }: Session): Promise<void> {
  if (!tab.items.length) return;
  await context.addInitScript(({ origin, items, mark }) => {
    if (location.origin !== origin || sessionStorage.getItem(mark)) return;
    for (const [name, value] of items) sessionStorage.setItem(name, value);
    sessionStorage.setItem(mark, "1");
  }, { ...tab, mark: MARK });
}

/** Take away everything that signing in left behind, but nothing that the form has stored. */
export async function endSession(page: Page, session: Session | undefined, watcher: Watcher, texts: readonly string[]): Promise<void> {
  const context = page.context();
  const origin = new URL(page.url()).origin;
  const signedIn = session?.state.origins.find((one) => one.origin === origin);
  const now = (await stateOf(context)).origins.find((one) => one.origin === origin);
  const names = {
    local: signedIn?.localStorage.map(({ name }) => name) ?? [],
    tab: session?.tab.origin === origin ? session.tab.items.map(([name]) => name) : [],
    // Older versions of Playwright do not know IndexedDB here.
    databases: (signedIn as { indexedDB?: { name: string }[] } | undefined)?.indexedDB?.map(({ name }) => name) ?? [],
  };
  const holdsText = (value: unknown): boolean => texts.some((text) => JSON.stringify(value).includes(JSON.stringify(text).slice(1, -1)));
  const tabNow = await page.evaluate(() => Object.entries({ ...sessionStorage }));
  const mixed = now?.localStorage.find(({ name, value }) => names.local.includes(name) && holdsText(value))?.name
    ?? tabNow.find(([name, value]) => names.tab.includes(name) && holdsText(value))?.[0]
    ?? (now as { indexedDB?: { name: string }[] } | undefined)?.indexedDB?.find((one) => names.databases.includes(one.name) && holdsText(one))?.name;
  if (mixed !== undefined) throw new Unchecked(`the app keeps the session and the draft together in "${mixed}", so the session cannot be ended without losing the draft`);

  await context.clearCookies({ name: new RegExp(`^(?!.*(${KEPT_COOKIES.source}))`, "i") });
  await page.evaluate(({ local, tab, databases }) => {
    for (const name of local) localStorage.removeItem(name);
    for (const name of tab) sessionStorage.removeItem(name);
    // It is only gone when the page has closed it, so there is no reason to wait.
    for (const name of databases) indexedDB.deleteDatabase(name);
  }, names);
  // Many apps also hold a token in memory. A request without it is answered like one with an old token.
  const old = new Set(watcher.tokens);
  // The page may not have sent it yet. Then it is known from where it was stored.
  const stored = [...(now?.localStorage ?? []).filter(({ name }) => names.local.includes(name)).map(({ value }) => value), ...tabNow.filter(([name]) => names.tab.includes(name)).map(([, value]) => value)];
  const isOld = (value: string): boolean => {
    const token = value.split(" ").at(-1)!;
    return old.has(value) || (token.length >= SHORTEST_TOKEN && stored.some((one) => one.includes(token)));
  };
  await context.route(() => true, (route) => {
    const headers = route.request().headers();
    const tokens = Object.keys(headers).filter((name) => TOKEN_HEADER.test(name) && isOld(headers[name]!));
    if (!tokens.length) return route.fallback();
    for (const name of tokens) delete headers[name];
    return route.fallback({ headers });
  });
}

/**
 * Sign in on the page where the app sent the user. A script normally opens the login page first, but that would lose
 * the way back that the app has remembered, so opening pages is left out here.
 */
export async function signInAgain(page: Page, script: LoginScript, asksToSignIn: () => Promise<boolean>, timeout: number): Promise<void> {
  let isOver = false;
  const guided = new Proxy(page, {
    get(target, name) {
      if (isOver) throw new Error("signed in already");
      if (name === "goto") return async () => null;
      const value: unknown = Reflect.get(target, name, target);
      return typeof value === "function" && name !== "constructor" ? value.bind(target) : value;
    },
  });
  let problem: string | undefined;
  let isDone = false;
  page.setDefaultTimeout(timeout);
  // It may wait for the page that normally comes after signing in. That is another one now, so its errors only count when it did not work.
  script(guided).catch((error: Error) => (problem = error.message.split("\n")[0])).finally(() => (isDone = true));
  const isIn = async (): Promise<boolean> => !(await asksToSignIn());
  const end = Date.now() + timeout;
  let worked = false;
  while (!worked && !isDone && Date.now() < end) worked = await steady(page, isIn, 1_000);
  worked ||= await steady(page, isIn, 5_000);
  if (!worked && problem === undefined) {
    // A script that signs in without the form leaves the page as it is. Most login pages send on somebody who is signed in.
    await page.reload().catch(() => {});
    worked = await steady(page, isIn, 5_000);
  }
  isOver = true;
  if (!worked) throw new Unchecked(`signing in again did not work on ${new URL(page.url()).pathname}${problem === undefined ? "" : `: ${problem}`}`);
}

/** Many apps give out a new token each time, and refuse the old one. Keep the newest, but nothing else that a page has stored, such as a draft. */
export async function renew(session: Session, context: BrowserContext): Promise<void> {
  const now = await stateOf(context).catch(() => undefined);
  if (!now) return;
  const origins = session.state.origins.map((old) => {
    const stored = now.origins.find(({ origin }) => origin === old.origin);
    return { ...old, localStorage: old.localStorage.map((item) => stored?.localStorage.find(({ name }) => name === item.name) ?? item) };
  });
  session.state = { cookies: now.cookies.length ? now.cookies : session.state.cookies, origins };
}
