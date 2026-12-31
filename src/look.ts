import type { Page } from "@playwright/test";
import { isSame, look, type Seen, type Typed } from "./fill.js";
import { STILL } from "./press.js";
import type { Editor, Form } from "./types.js";
import type { Watcher } from "./watch.js";

/** Some apps put a draft back a moment after the page is there. */
const LATE_DRAFT = 1_500;
/** Names of buttons and links that bring a draft back. */
const OFFER = /^(restore|recover|resume editing|continue (editing|writing|where you left off))\b|\b(restore|recover|load|use|resume|open|continue|keep)\b.*\b(draft|unsaved|changes|text|entry)\b/i;

export interface Around {
  page: Page;
  form: Form;
  typed: readonly Typed[];
  editors: readonly Editor[];
  watcher: Watcher;
  timeout: number;
  /** Whether a draft was put back because the app asked "Restore your draft?" in a dialog. */
  wasAsked(): boolean;
}

export interface Found {
  /** What is still there, by the key of the field. */
  text: Map<string, "kept" | "offered">;
  /** Whether at least one of the fields is on this page, with or without its text. */
  onForm: boolean;
  /** Framed fields whose editable elements were observed ready on a settled page. */
  observedFrames: Set<string>;
}

const isLong = ({ kind, value }: Typed): boolean => (kind === "text" || kind === "long text") && value.length > 3;

function holds({ value, options }: Seen, typed: Typed): boolean {
  if (isSame(value, typed.value) || (typed.text !== "" && options.some((one) => one.on && one.text === typed.text))) return true;
  return value !== "" && typed.value !== "" && Number(value) === Number(typed.value);
}

function fieldsWith(seen: readonly Seen[], typed: readonly Typed[]): { kept: Set<string>; onForm: boolean; observedFrames: Set<string> } {
  const kept = new Set<string>();
  const observedFrames = new Set<string>();
  let onForm = false;
  for (const one of typed) {
    const same = seen.find(({ key }) => key === one.key) ?? (one.name === "" ? undefined : seen.find(({ name }) => name === one.name));
    onForm ||= same !== undefined;
    if (one.framed && same) observedFrames.add(one.key);
    if ((same && holds(same, one)) || (!one.framed && isLong(one) && seen.some(({ value }) => isSame(value, one.value)))) kept.add(one.key);
  }
  return { kept, onForm, observedFrames };
}

/** Look at the fields until they do not change anymore. */
async function settled({ page, typed, editors, watcher, timeout }: Around): Promise<{ kept: Set<string>; onForm: boolean; observedFrames: Set<string> }> {
  const start = Date.now();
  let [before, since] = ["", Date.now()];
  let result = { kept: new Set<string>(), onForm: false, observedFrames: new Set<string>() };
  for (; Date.now() - start < timeout; await page.waitForTimeout(100)) {
    // While the page moves to another address, there is nothing to look at.
    const seen = await look(page, editors).catch(() => undefined);
    const now = seen && JSON.stringify([page.url(), seen.map(({ key, value }) => [key, value])]);
    if (now === undefined || now !== before) [before, since] = [now ?? "", Date.now()];
    if (!seen) {
      result.observedFrames.clear();
      for (const one of typed) if (one.framed) result.kept.delete(one.key);
      continue;
    }
    result = fieldsWith(seen, typed);
    const isComplete = result.kept.size === typed.length;
    if (Date.now() - since >= STILL && watcher.quietFor(STILL) && (isComplete || Date.now() - start >= LATE_DRAFT)) return result;
  }
  // Unsettled observations cannot establish that a framed editor lost text.
  result.observedFrames.clear();
  return result;
}

/** Look for the text on the page as it is now, and accept a draft when the page offers one. */
export async function search(around: Around): Promise<Found> {
  const { page, form, typed } = around;
  const first = await settled(around);
  const observedFrames = first.observedFrames;
  const text = new Map<string, "kept" | "offered">([...first.kept].map((key) => [key, around.wasAsked() ? "offered" : "kept"]));
  const missing = (): Typed[] => typed.filter(({ key }) => !text.has(key));
  if (missing().length) {
    // The text itself can be somewhere else, such as in a message that was not sent.
    const shown = await page.evaluate(() => document.body.innerText).catch(() => "");
    const flat = shown.replace(/\s+/g, " ");
    for (const one of missing()) if (isLong(one) && flat.includes(one.value.replace(/\s+/g, " ").trim())) text.set(one.key, "offered");
  }
  if (missing().length) {
    const offers = page.getByRole("button").or(page.getByRole("link")).filter({ visible: true });
    const names = await offers.evaluateAll((all) => all.map((one) => (one.getAttribute("aria-label") || (one as HTMLInputElement).value || one.textContent || "").replace(/\s+/g, " ").trim())).catch(() => []);
    const index = names.findIndex((name) => (form.restore === undefined ? OFFER.test(name) : name === form.restore));
    // An offer only counts when it brings the text back.
    if (index >= 0 && (await offers.nth(index).click({ timeout: 3_000 }).then(() => true, () => false))) {
      const restored = await settled(around);
      for (const key of restored.observedFrames) observedFrames.add(key);
      for (const key of restored.kept) if (!text.has(key)) text.set(key, "offered");
    }
  }
  return { text, onForm: first.onForm, observedFrames };
}
