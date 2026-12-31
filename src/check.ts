import type { BrowserContext } from "@playwright/test";
import { charactersOf, fill, isSame, look, unknownEditors, type Typed } from "./fill.js";
import { createHandle } from "./handle.js";
import { mayTouch } from "./guard.js";
import { findSave, untilQuiet, untilReady } from "./press.js";
import { comeBack, pagesOf } from "./return.js";
import { asksForPassword, isLoginUrl, type LoginScript, type Session } from "./session.js";
import { SignInNeeded, StillSignedIn, Unchecked, type Editor, type Form, type FormResult, type Kind, type Outcome, type Problem } from "./types.js";
import { watch } from "./watch.js";

export interface Once {
  form: Form;
  open: URL;
  problem: Problem;
  editors: readonly Editor[];
  session: Session | undefined;
  login: LoginScript | undefined;
  allowHosts: readonly string[];
  wait: number;
  timeout: number;
  /** Another one each time, so that what was typed is never the same. */
  run: number;
  backFromLogin: boolean;
}

export interface Attempt {
  status: "checked" | "unchecked" | "still-signed-in" | "sign-in-needed";
  reason: string;
  fields: { key: string; field: string; kind: Kind; characters: number; outcome: Outcome }[];
  details: string[];
  leftOut: FormResult["leftOut"];
  couldGoBack: boolean;
}

/** One form and one problem: fill the form, cause the problem, go back like a user, and look. */
export async function attempt(context: BrowserContext, once: Once): Promise<Attempt> {
  const { form, open, problem, editors, session, timeout } = once;
  const isForm = (url: URL): boolean => url.origin === open.origin && url.pathname === open.pathname;
  const isLogin = (url: URL): boolean => !isForm(url) && isLoginUrl(url, session);
  const page = await context.newPage();
  const watcher = watch(page, isLogin);
  const handle = createHandle({ page, form, session, watcher, isLogin, timeout });
  const result: Attempt = { status: "unchecked", reason: "", fields: [], details: handle.details, leftOut: [], couldGoBack: false };
  try {
    await problem.prepare?.(page, handle);
    const response = await page.goto(open.href, { timeout, waitUntil: "domcontentloaded" }).catch((error: Error) => {
      throw new Unchecked(`the page could not be opened: ${error.message.split("\n")[0]!.replace(/^page\.goto: /, "")}`);
    });
    if (response && response.status() >= 400 && ![401, 403].includes(response.status())) throw new Unchecked(`the page answered ${response.status()}`);
    await untilReady(page, form, editors, watcher, timeout).catch(async (error: Error) => {
      const now = new URL(page.url());
      if (!mayTouch(now, once.allowHosts)) throw new Unchecked(`the page moved to ${now.host}`);
      if (response?.status() === 401 || response?.status() === 403 || isLogin(now) || (await asksForPassword(page))) throw new SignInNeeded(`the app asks to sign in on ${now.pathname}`);
      throw isForm(now) ? error : new Unchecked(`the page moved to ${now.pathname}. ${error.message}`);
    });

    // Nobody types right away, and some apps only notice what changes when the page has been open for a while.
    await page.waitForTimeout(once.wait);
    handle.isTyping = true;
    const filled = await fill(page, form, editors, await findSave(page, form), once.run);
    result.leftOut = [...filled.leftOut, ...(await unknownEditors(page, editors))];
    handle.texts = filled.typed.filter(({ kind, value }) => /text/.test(kind) && value.length > 3).map(({ value }) => value);
    watcher.typed(handle.texts);
    await page.waitForTimeout(once.wait);
    await untilQuiet(page, watcher, timeout);
    const typed = await accepted(filled.typed, result.leftOut);
    if (!typed.length) throw new Unchecked(`nothing could be typed into the form${result.leftOut.length ? `: ${result.leftOut.map(({ field, reason }) => `${field} (${reason})`).join(", ")}` : ""}`);

    handle.url = page.url();
    const pagesBefore = await pagesOf(page);
    await problem.cause(page, handle);
    const happened = await problem.happened(page, handle);
    if (happened !== true) throw new Unchecked(happened === false ? "the problem did not happen" : happened);

    const { outcomes, couldGoBack } = await comeBack({
      page, form, typed, editors, watcher, timeout, handle, pagesBefore, login: once.login, backFromLogin: once.backFromLogin, wasAsked: () => handle.restored,
    });
    return { ...result, status: "checked", couldGoBack, fields: typed.map((one) => ({ key: one.key, field: one.label, kind: one.kind, characters: charactersOf(one), outcome: outcomes.get(one.key)! })) };
  } catch (error) {
    const { message } = error as Error;
    const isGone = /has been closed|crashed/i.test(message);
    if (!(error instanceof Unchecked) && !isGone) throw error;
    return { ...result, status: error instanceof StillSignedIn ? "still-signed-in" : error instanceof SignInNeeded ? "sign-in-needed" : "unchecked", reason: isGone ? "the page was closed, or it crashed" : message };
  } finally {
    await watcher.stop();
  }

  /** The app can write a value in another way, such as a phone number with spaces, or throw it away. */
  async function accepted(all: Typed[], leftOut: FormResult["leftOut"]): Promise<Typed[]> {
    const seen = await look(page, editors);
    return all.flatMap((one) => {
      const now = seen.find(({ key }) => key === one.key);
      if (now?.value && (one.kind === "checkbox" ? now.value === one.value : true)) return [{ ...one, value: isSame(now.value, one.value) ? one.value : now.value }];
      leftOut.push({ field: one.label, reason: "the form did not keep it, although nothing went wrong yet" });
      return [];
    });
  }
}
