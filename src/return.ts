import type { Page } from "@playwright/test";
import type { Typed } from "./fill.js";
import type { Handle } from "./handle.js";
import { search, type Around, type Found } from "./look.js";
import { untilQuiet } from "./press.js";
import { signInAgain, type LoginScript } from "./session.js";
import { Unchecked, type Outcome } from "./types.js";

export interface Trip extends Around {
  handle: Handle;
  login: LoginScript | undefined;
  /** How many pages the browser could go back to, just before the problem. */
  pagesBefore: number;
  /** On the login page, press Back instead of signing in. */
  backFromLogin: boolean;
}

export interface Returned {
  outcomes: Map<string, Outcome>;
  /** Something is lost, and Back was not tried, because signing in came first. */
  couldGoBack: boolean;
}

export const pagesOf = (page: Page): Promise<number> => page.evaluate(() => history.length).catch(() => Infinity);

/** Go the way that a user would go after the problem, and look for the text at every stop. */
export async function comeBack(trip: Trip): Promise<Returned> {
  const { page, typed, handle, login, timeout, watcher } = trip;
  await untilQuiet(page, watcher, timeout);
  let couldGoBack = false;
  let here: Found;
  const observedFrames = new Set<string>();
  const lookHere = async (): Promise<Found> => {
    const found = await search(trip);
    // The same iframe ID may be reused on another page; it is not evidence of loss there.
    if (page.url() === handle.url) for (const key of found.observedFrames) observedFrames.add(key);
    return found;
  };
  let afterBack: Found["text"] = new Map();
  let isSentByReload = false;
  const isMissing = ({ key }: Typed): boolean => !here.text.has(key);
  const canGoBack = async (): Promise<boolean> => !handle.wentBack && (await pagesOf(page)) > trip.pagesBefore;

  if (await handle.onLoginPage()) {
    couldGoBack = await canGoBack();
    if (trip.backFromLogin) {
      await handle.back();
      here = { text: new Map(), onForm: false, observedFrames: new Set() };
      afterBack = (await lookHere()).text;
    } else {
      if (!login) throw new Unchecked(`the app moved to ${new URL(page.url()).pathname}. Give a "login" script`);
      await signInAgain(page, login, () => handle.onLoginPage(), timeout);
      here = await lookHere();
      if (typed.some(isMissing) && !here.onForm) {
        handle.details.push(`after signing in, the app goes to ${new URL(page.url()).pathname} and not back to the form`);
        await page.goto(handle.url, { timeout, waitUntil: "domcontentloaded" }).catch(() => {});
        const there = await lookHere();
        here = { text: new Map([...there.text, ...here.text]), onForm: there.onForm, observedFrames: there.observedFrames };
      }
      // A page that the browser may not keep is asked for again, and before signing in that only leads to the login page.
      // So the text can also come back now, some pages back. The page with the text is where the form was filled.
      const steps = (await pagesOf(page)) - trip.pagesBefore;
      for (let step = 1; step <= steps && Number.isFinite(steps) && typed.some((one) => isMissing(one) && !afterBack.has(one.key)); step++) {
        await handle.back();
        const { text } = await lookHere();
        if (step > 1 && [...text.keys()].some((key) => !here.text.has(key) && !afterBack.has(key))) handle.details.push(`after signing in, Back has to be pressed ${step} times`);
        afterBack = new Map([...afterBack, ...text]);
      }
      couldGoBack &&= typed.some((one) => isMissing(one) && !afterBack.has(one.key));
    }
  } else {
    here = await lookHere();
    if (typed.some(isMissing) && (await canGoBack())) {
      await handle.back();
      afterBack = (await lookHere()).text;
    } else if (typed.some(isMissing) && page.url().startsWith("chrome-error:")) {
      // A form that is sent to its own address takes the place of its page in the history, so Back leads past it.
      // The browser still has what was sent. The request is stopped again, like the first one.
      watcher.forget();
      await page.reload({ timeout, waitUntil: "commit" }).catch(() => {});
      await untilQuiet(page, watcher, timeout);
      isSentByReload = watcher.writes().some(({ carriesText }) => carriesText);
    }
  }

  const outcomeOf = ({ key }: Typed): Outcome => (handle.stayed ? "warned" : here.text.get(key) ?? (afterBack.has(key) ? "after-back" : isSentByReload ? "after-reload" : handle.asked ? "warned" : "lost"));
  const uncertain = typed.find((one) => one.framed && outcomeOf(one) === "lost" && !observedFrames.has(one.key));
  if (uncertain) throw new Unchecked(`the framed editor "${uncertain.label}" was not ready after returning to the form`);
  return { outcomes: new Map(typed.map((one) => [one.key, outcomeOf(one)])), couldGoBack };
}
