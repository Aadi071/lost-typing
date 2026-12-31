import type { Locator, Page } from "@playwright/test";
import { look } from "./fill.js";
import { Unchecked, type Editor, type Form } from "./types.js";
import type { Watcher } from "./watch.js";

const STEP = 100;
/** Values and requests have to be still for this long. */
export const STILL = 500;
/** How long a click on Save may take to send something. */
const REACTION = 3_000;
/** Some apps clear the form or move on a moment after the answer. */
const AFTERWARDS = 700;

const BUTTONS = "button, input[type=submit], input[type=image]";

export function buttonIn(page: Page, name: string): Locator {
  return name.startsWith("css=") ? page.locator(name) : page.getByRole("button", { name, exact: true });
}

/** Places of the buttons that send a form with something to type in. Searching and signing in do not count. */
function sendingButtons(all: Element[]): number[] {
  return all.flatMap((element, index) => {
    const { form, type } = element as HTMLButtonElement;
    if (!form || !/^(submit|image)$/.test(type) || !element.getClientRects().length || form.matches("[role=search], search *")) return [];
    const fields = ([...form.elements] as HTMLInputElement[]).filter((one) => one.matches("input:not([type=hidden], [type=submit], [type=button]), textarea, select") && one.getClientRects().length);
    return fields.length && !fields.some(({ type }) => type === "password" || type === "search") ? [index] : [];
  });
}

/** The Save button of the form. Throws when there is not exactly one. */
export async function findSave(page: Page, form: Form): Promise<Locator> {
  const name = form.save ?? "Save";
  const button = buttonIn(page, name).filter({ visible: true });
  const count = await button.count();
  if (count === 1) return button;
  if (count > 1) throw new Unchecked(`there are ${count} buttons "${name}". Name one with a selector, such as "css=form#edit button[type=submit]"`);
  if (form.save === undefined) {
    const sending = await page.locator(BUTTONS).evaluateAll(sendingButtons);
    if (sending.length === 1) return page.locator(BUTTONS).nth(sending[0]!);
  }
  const names = await page.getByRole("button").filter({ visible: true }).evaluateAll((all) => all.map((one) => (one.getAttribute("aria-label") || (one as HTMLInputElement).value || one.textContent || "").replace(/\s+/g, " ").trim()));
  const likely = (one: string): number => Number(!/\b(save|update|submit|send|create|apply|store|publish|post|done|ok)\b/i.test(one));
  const others = [...new Set(names.filter(Boolean))].sort((a, b) => likely(a) - likely(b)).slice(0, 8).map((one) => JSON.stringify(one.slice(0, 40))).join(", ");
  throw new Unchecked(`there is no button "${name}" on ${new URL(page.url()).pathname}. ${others ? `Name one of these with "save": ${others}` : "It has no buttons"}`);
}

/** Wait until the form is there and nothing moves anymore. What is typed too early can be thrown away by the app. */
export async function untilReady(page: Page, form: Form, editors: readonly Editor[], watcher: Watcher, timeout: number): Promise<void> {
  const end = Date.now() + timeout;
  if (form.ready !== undefined) {
    await page.locator(form.ready).first().waitFor({ timeout }).catch(() => {
      throw new Unchecked(`"${form.ready}" did not appear within ${timeout / 1000} seconds`);
    });
  }
  let [before, since] = ["", Date.now()];
  let problem: Error | undefined;
  for (; Date.now() < end; await page.waitForTimeout(STEP)) {
    try {
      const fields = await look(page, editors, await findSave(page, form));
      problem = fields.length ? undefined : new Unchecked(`there is nothing to type in on ${new URL(page.url()).pathname}`);
      const now = JSON.stringify(fields.map(({ key, value }) => [key, value]));
      if (now !== before) [before, since] = [now, Date.now()];
      if (!problem && Date.now() - since >= STILL && watcher.quietFor(STILL)) return;
    } catch (error) {
      // The page can be on its way to another address.
      [problem, before] = [error as Error, ""];
      // It will not get better when nothing loads anymore.
      if (problem instanceof Unchecked && watcher.quietFor(2_000) && end - Date.now() < timeout - 3_000) break;
    }
  }
  throw problem ?? new Unchecked(`the page was still busy after ${timeout / 1000} seconds`);
}

interface State {
  /** Fields that the app or the browser marks as wrong. */
  invalid: string[];
  dialogs: string[];
}

/** Runs in the page. */
function stateOf(save: Element | null): State {
  const isShown = (element: Element): boolean => element.getClientRects().length > 0;
  const nameOf = (element: Element): string => ((element as HTMLInputElement).labels?.[0]?.textContent || element.getAttribute("aria-label") || element.getAttribute("name") || element.id || element.tagName.toLowerCase()).replace(/\s+/g, " ").trim().slice(0, 60);
  const button = save as HTMLButtonElement | null;
  const form = button?.form;
  const blocking = form && !form.noValidate && !button.formNoValidate ? ([...form.elements] as HTMLInputElement[]).filter((one) => one.willValidate && !one.validity.valid) : [];
  const marked = [...document.querySelectorAll("[aria-invalid=true]")].filter(isShown);
  const dialogs = [...document.querySelectorAll("dialog[open], [role=dialog], [role=alertdialog]")].filter(isShown);
  return { invalid: [...new Set([...blocking, ...marked].map(nameOf))], dialogs: dialogs.map((one) => (one.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 100)) };
}

/** Texts of the dialogs that the app shows on the page. */
export const dialogsOn = (page: Page): Promise<string[]> => page.evaluate(stateOf, null).then(({ dialogs }) => dialogs, () => []);

/** Press Save, and wait until everything that it started is done. Gives the reason when nothing was sent. */
export async function pressSave(page: Page, form: Form, watcher: Watcher, timeout: number): Promise<string | undefined> {
  const button = await findSave(page, form);
  if (!(await button.isEnabled()) || (await button.getAttribute("aria-disabled")) === "true") return "Save is disabled, although the form is filled. Give values that the form accepts with \"values\"";
  const handle = await button.elementHandle();
  const before = await page.evaluate(stateOf, handle);
  watcher.forget();
  await button.click({ timeout }).catch((error: Error) => {
    throw new Unchecked(`Save could not be pressed: ${error.message.split("\n")[0]!.replace(/^locator\.click: /, "")}`);
  });
  if (form.confirm !== undefined) {
    await buttonIn(page, form.confirm).filter({ visible: true }).last().click({ timeout: REACTION }).catch(() => {
      throw new Unchecked(`there was no button "${form.confirm}" after pressing Save`);
    });
  }
  const start = Date.now();
  while (Date.now() - start < REACTION && !watcher.writes().length) await page.waitForTimeout(STEP);
  await untilQuiet(page, watcher, timeout);
  await page.waitForTimeout(AFTERWARDS);
  await untilQuiet(page, watcher, timeout);

  // Without the text in it, a request can also be something else, such as a visitor counter.
  if (watcher.writes().some(({ carriesText }) => carriesText)) return undefined;
  const now = await page.evaluate(stateOf, null).catch(() => undefined);
  const invalid = [...new Set([...before.invalid, ...(now?.invalid ?? [])])];
  if (invalid.length) return `the form does not accept what was typed into ${invalid.map((one) => JSON.stringify(one)).join(", ")}. Give a value that it accepts with "values"`;
  const dialog = now?.dialogs.find((one) => !before.dialogs.includes(one));
  if (dialog !== undefined && !watcher.writes().length) return `Save opened a dialog: ${JSON.stringify(dialog)}. Name the button to press in it with "confirm"`;
  return watcher.writes().length ? undefined : "Save sent nothing";
}

export async function untilQuiet(page: Page, watcher: Watcher, timeout: number): Promise<void> {
  const end = Date.now() + timeout;
  while (!watcher.quietFor(STILL) && Date.now() < end) await page.waitForTimeout(STEP);
}
