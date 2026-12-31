import { StillSignedIn, Unchecked, type Problem } from "../types.js";

/** Some apps say first that the session has ended, and open the login page a few seconds later. */
const MOVES_LATE = 4_000;

/** Somebody comes back from lunch, and presses Save. */
export const sessionEnds: Problem = {
  name: "session-ends",
  title: "Session ends",
  async cause(page, form) {
    await form.endSession();
    await form.save();
    if (form.writes.some(({ refused }) => refused) && !(await form.onLoginPage())) {
      const from = page.url();
      await page.waitForURL((url) => url.href !== from, { timeout: MOVES_LATE, waitUntil: "commit" }).catch(() => {});
    }
  },
  async happened(page, form) {
    if (await form.onLoginPage()) return true;
    if (form.trouble !== undefined) return form.trouble;
    // An app can send more than the form, so the last request with the text decides.
    const save = form.writes.findLast(({ carriesText }) => carriesText) ?? form.writes.at(-1)!;
    const name = `${save.method} ${save.url.pathname}`;
    if (save.refused || save.status === 404 || (save.status ?? 0) >= 500) return true;
    if (save.status === undefined) return `${name} got no answer. A save to another host is stopped, unless you name it with --allow-host`;
    // Most servers that build their pages themselves move on after saving, and show the form again when they do not accept a value.
    if (save.status === 200 && save.isPage && page.url() === form.url) throw new StillSignedIn(`${name} answered with a page and did not ask to sign in. Either it was saved without the session, or a value was not accepted. Then give one with "values"`);
    if (save.status < 400) throw new StillSignedIn(`Save still worked after the session was removed (${name} answered ${save.status}), so it did not really end`);
    // Some frameworks answer in this way when the session is gone, but then the form is gone too.
    const isFormThere = page.url() === form.url;
    if (isFormThere) throw new Unchecked(`${name} answered ${save.status}, which can be about the values and not about the session. Give values that the form accepts with "values"`);
    return true;
  },
};
