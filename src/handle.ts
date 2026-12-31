import type { Dialog, Page, Request, Route } from "@playwright/test";
import { dialogsOn, findSave, pressSave } from "./press.js";
import { asksForPassword, endSession, type Session } from "./session.js";
import { Unchecked, type Form, type FormHandle } from "./types.js";
import { isWrite, type Watcher } from "./watch.js";

const RESTORE = /restore|recover|draft|continue where|left off/i;
const THROW_AWAY = /discard|delete|remove|start over|throw/i;
/** Links that do more than open a page. */
const NOT_A_VISIT = "log-?out|log_out|sign-?out|sign_out|delete|remove|destroy|download|export";

export interface Handle extends FormHandle {
  url: string;
  /** What was typed. Empty until the form is filled. */
  texts: string[];
  /** Somebody types now, so nothing may be saved when `stopSaves` was called. */
  isTyping: boolean;
  /** The browser or the app asked before the page was left. */
  asked: boolean;
  /** The app shows its own question, and the form is still there. */
  stayed: boolean;
  /** The app asked whether to put a draft back. The answer was yes. */
  restored: boolean;
  /** Back was pressed already. */
  wentBack: boolean;
  details: string[];
}

interface Parts {
  page: Page;
  form: Form;
  session: Session | undefined;
  watcher: Watcher;
  /** Whether an address is the login page. */
  isLogin(url: URL): boolean;
  timeout: number;
}

export function createHandle({ page, form, session, watcher, isLogin, timeout }: Parts): Handle {
  let isLeaving = false;
  let trouble: string | undefined;
  let socketText = false;

  page.on("dialog", (dialog: Dialog) => {
    const [type, message] = [dialog.type(), dialog.message()];
    let isYes = true;
    if (type === "beforeunload" || (type === "confirm" && isLeaving)) handle.asked = true;
    else if (type === "confirm" && THROW_AWAY.test(message)) isYes = false;
    else if (type === "confirm" && RESTORE.test(message)) handle.restored = true;
    void (isYes ? dialog.accept() : dialog.dismiss()).catch(() => {});
  });

  const answer = async (route: Route, request: Request, how: string): Promise<void> => {
    watcher.stopped(request);
    if (how === "no connection") return route.abort("internetdisconnected");
    // A real server needs a moment too, and some apps show something else until then.
    await new Promise((resolve) => setTimeout(resolve, 100));
    return route.fulfill(request.isNavigationRequest()
      ? { status: 500, contentType: "text/html", body: "<!doctype html><title>500</title><h1>500 Internal Server Error</h1>" }
      : { status: 500, json: { error: "Internal Server Error", message: "Internal Server Error" } });
  };

  const handle: Handle = {
    url: "", texts: [], isTyping: false, asked: false, stayed: false, restored: false, wentBack: false, details: [],
    get writes() {
      return watcher.writes();
    },
    get trouble() {
      return trouble;
    },
    async onLoginPage() {
      // The page is the form itself when its address did not change and it still has its button.
      if (isLogin(new URL(page.url()))) return true;
      return (await asksForPassword(page)) && !(await findSave(page, form).then(() => true, () => false));
    },
    async save() {
      trouble = await pressSave(page, form, watcher, timeout);
      if (trouble === "Save sent nothing" && socketText) trouble = "the form is sent through a WebSocket, which is not supported yet";
    },
    async stopSaves(how) {
      await page.context().route(() => true, (route, request) => (handle.isTyping && isWrite(request) ? answer(route, request, how).catch(() => {}) : route.fallback()));
      await page.context().routeWebSocket(() => true, (socket) => {
        const server = socket.connectToServer();
        socket.onMessage((message) => {
          if (!handle.isTyping) return server.send(message);
          const text = decodeURIComponent(String(message).replace(/%(?![\da-f]{2})/gi, "%25"));
          socketText ||= handle.texts.some((one) => text.includes(one));
        });
      });
    },
    endSession: () => endSession(page, session, watcher, handle.texts),
    async leave() {
      isLeaving = true;
      const from = page.url();
      const dialogs = await dialogsOn(page);
      const links = page.locator("a[href]");
      const link = await links.evaluateAll((all, notAVisit) => {
        const unwanted = new RegExp(notAVisit, "i");
        const good = (all as HTMLAnchorElement[]).map((one, index) => ({ one, index, name: (one.getAttribute("aria-label") || one.textContent || "").replace(/\s+/g, " ").trim() })).filter(({ one, name }) =>
          one.origin === location.origin && one.pathname !== location.pathname && one.getClientRects().length && !one.download && (one.target === "" || one.target === "_self")
          && !unwanted.test(`${one.pathname} ${name}`) && !/\.\w{2,4}$/.test(one.pathname) && ![...one.attributes].some(({ name }) => /^(data-(turbo-)?method|onclick|hx-(post|put|patch|delete))$/.test(name)));
        const { index, name } = good.find(({ one }) => one.closest("header, nav, [role=navigation]")) ?? good[0] ?? { index: -1, name: "" };
        return { index, name: name.slice(0, 40) };
      }, NOT_A_VISIT);
      const moved = (): Promise<boolean> => page.waitForURL((url) => url.href !== from, { timeout: 3_000, waitUntil: "commit" }).then(() => true, () => false);
      if (link.index >= 0) {
        await links.nth(link.index).click({ timeout: 3_000 }).catch((error: Error) => {
          throw new Unchecked(`the link "${link.name}" could not be clicked: ${error.message.split("\n")[0]!.replace(/^locator\.click: /, "")}`);
        });
        handle.details.push(`left with the link ${JSON.stringify(link.name)}`);
        if (!(await moved())) {
          if (!(await dialogsOn(page)).some((one) => !dialogs.includes(one))) throw new Unchecked(`the link ${JSON.stringify(link.name)} did not leave the page`);
          [handle.asked, handle.stayed] = [true, true];
        }
      } else {
        const home = new URL("/", from).href;
        await page.goto(home === from ? "about:blank" : home, { timeout, waitUntil: "domcontentloaded" }).catch(() => {});
        handle.details.push("left by opening another address, because the page has no link");
      }
      isLeaving = false;
    },
    async back() {
      handle.wentBack = true;
      isLeaving = true;
      const from = page.url();
      // A form that was sent to its own address has the same one before and after.
      const moved = page.waitForEvent("framenavigated", { predicate: (frame) => frame === page.mainFrame(), timeout: 5_000 });
      moved.catch(() => {});
      // The error page of the browser cannot run a script. Anywhere else, Playwright's own goBack would wait for a page
      // to load, and a page that the browser has kept does not load again.
      if (from.startsWith("chrome-error:")) await page.goBack({ timeout: 5_000, waitUntil: "commit" }).catch(() => {});
      else await page.evaluate(() => void setTimeout(() => history.back())).catch(() => {});
      await Promise.any([moved, page.waitForFunction((address) => location.href !== address, from, { timeout: 5_000 })]).catch(() => {});
      isLeaving = false;
    },
  };
  return handle;
}
