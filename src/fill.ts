import type { Locator, Page } from "@playwright/test";
import { Unchecked, type Editor, type Form, type FormResult, type Kind } from "./types.js";

const FIELDS = "input, textarea, select";
const MOST_FIELDS = 100;

interface Option {
  /** For a radio button: its place among all elements that `FIELDS` finds. */
  index: number;
  value: string;
  text: string;
  on: boolean;
  usable: boolean;
}

/** A field as the page shows it now. */
export interface Seen {
  /** The same field has the same key after the page was opened again. */
  key: string;
  label: string;
  name: string;
  index: number;
  tag: "input" | "textarea" | "select" | "radio" | "editor";
  type: string;
  /** What is in it, or what is chosen. */
  value: string;
  usable: boolean;
  required: boolean;
  /** Why it is not for typing. Empty when it is. */
  leaveOut: string;
  options: Option[];
  limits: { min: string; max: string; step: string; length: number };
  editor?: Editor;
  frameIndex?: number;
  frameSelector?: string;
}

/** A field that was filled. */
export interface Typed {
  key: string;
  label: string;
  name: string;
  kind: Kind;
  value: string;
  /** A framed editor must be seen ready again before its text can be called lost. */
  framed?: boolean;
  /** What a list shows for the value. Some frameworks make new values each time. */
  text: string;
}

/** Runs in the page, on all fields that Playwright finds there. `save` is given to only get the fields that belong to it. */
function describe(elements: Element[], save: Element | null): Omit<Seen, "editor">[] {
  const clean = (text: string | null | undefined): string => (text ?? "").replace(/\s+/g, " ").replace(/^[\s*:]+|[\s*:]+$/g, "").slice(0, 80);
  const textOf = (element: Element | null | undefined): string => {
    if (!element) return "";
    const copy = element.cloneNode(true) as Element;
    copy.querySelectorAll("input, textarea, select, button, script, style, [aria-hidden=true]").forEach((one) => one.remove());
    return clean(copy.textContent);
  };
  const labelOf = (element: Element): string => {
    const root = element.getRootNode() as Document | ShadowRoot;
    const named = (element.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).map((id) => textOf(root.getElementById(id))).join(" ");
    return clean(named) || [...((element as HTMLInputElement).labels ?? [])].map(textOf).find(Boolean) || clean(element.getAttribute("aria-label")) || clean(element.getAttribute("placeholder"));
  };
  const isShown = (element: Element): boolean => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";
  const isSearch = (element: HTMLInputElement): boolean =>
    element.type === "search" || element.getAttribute("role") === "searchbox" || element.closest("[role=search], search") !== null || /^(q|s|query|search|filter)$|\b(search|filter)\b/i.test(element.name || element.getAttribute("placeholder") || element.getAttribute("aria-label") || "");
  const reasonOf = (element: HTMLInputElement, label: string): string => {
    const about = `${element.name} ${element.id} ${label}`;
    if (element.type === "password" || /^(current|new)-password|one-time-code/.test(element.autocomplete)) return "a password is never expected to be kept";
    if (/^cc-/.test(element.autocomplete) || /card.?(number|no\b)|\b(cvv|cvc|iban)\b/i.test(about)) return "payment details are never expected to be kept";
    if (element.type === "file") return "files are not supported yet";
    if (element.getAttribute("role") === "combobox" || element.getAttribute("aria-autocomplete") === "list") return "a field that suggests values is not supported yet";
    return "";
  };

  const formOf = (element: Element): Element | null => (element as HTMLInputElement).form ?? element.closest("form");
  const all = elements.map((element, index) => ({ element: element as HTMLInputElement, index })).filter(({ element }) => isShown(element) && !isSearch(element) && !/^(hidden|submit|button|image|reset)$/.test(element.type));
  let wanted = all;
  if (save) {
    const own = formOf(save);
    const groups = Map.groupBy(all, ({ element }) => formOf(element));
    // A Save button outside of the form, such as in a header, belongs to the biggest one.
    wanted = (own && groups.get(own)) ?? groups.get(null) ?? [...groups.values()].sort((a, b) => b.length - a.length)[0] ?? [];
  }

  // Every field is counted, also the ones that are not wanted, so that the keys are the same without a Save button.
  const seen: Omit<Seen, "editor">[] = [];
  const radios = new Map<string, Omit<Seen, "editor">>();
  const forms = new Map<Element | null, number>();
  const counts = new Map<string, number>();
  for (const { element, index } of all) {
    const tag = element.tagName.toLowerCase() as "input" | "textarea" | "select";
    const isRadio = element.type === "radio";
    const usable = !element.matches(":disabled") && !element.readOnly;
    const own = labelOf(element);
    const legend = textOf(element.closest("fieldset, [role=radiogroup]")?.querySelector("legend")) || clean(element.closest("[role=radiogroup]")?.getAttribute("aria-label"));
    if (isRadio) {
      const form = formOf(element);
      if (!forms.has(form)) forms.set(form, forms.size);
      const option = { index, value: element.value, text: own, on: element.checked, usable };
      const group = radios.get(`${forms.get(form)} ${element.name}`);
      if (group) {
        group.options.push(option);
        group.usable ||= usable;
        if (option.on) group.value = option.value;
        continue;
      }
    }
    const label = (isRadio ? legend : own) || element.name || element.id || tag;
    // Ids are not used, because some frameworks make new ones each time. Numbers can be counters, such as "12 characters left".
    const base = `${element.name}|${label}`.replace(/\d+/g, "#");
    counts.set(base, (counts.get(base) ?? 0) + 1);
    const select = element as unknown as HTMLSelectElement;
    const one: Omit<Seen, "editor"> = {
      key: `${base}|${counts.get(base)}`,
      label,
      name: element.name,
      index,
      tag: isRadio ? "radio" : tag,
      type: element.type,
      value: element.type === "checkbox" ? String(element.checked) : tag === "select" ? [...select.selectedOptions].map((option) => option.value).join("\n") : isRadio && !element.checked ? "" : element.value,
      usable,
      required: element.required,
      leaveOut: reasonOf(element, label),
      options: isRadio
        ? [{ index, value: element.value, text: own, on: element.checked, usable }]
        : tag === "select" ? [...select.options].map((option, i) => ({ index: i, value: option.value, text: clean(option.text), on: option.selected, usable: !option.disabled && option.value !== "" })) : [],
      limits: { min: element.min ?? "", max: element.max ?? "", step: element.step ?? "", length: element.maxLength ?? -1 },
    };
    seen.push(one);
    if (isRadio) radios.set(`${forms.get(formOf(element))} ${element.name}`, one);
  }
  const indexes = new Set(wanted.map(({ index }) => index));
  return seen.filter(({ index }) => indexes.has(index));
}

/** The same locator is used for reading and typing. Each matching frame is handled separately. */
function editorFields(page: Page, editor: Editor, frameIndex?: number, frameSelector?: string): Locator {
  if (frameIndex === undefined) return page.locator(editor.selector).filter({ visible: true });
  const frames = page.locator(editor.frame!).filter({ visible: true });
  const frame = frameSelector === undefined ? frames.nth(frameIndex) : frames.and(page.locator(frameSelector));
  return frame.contentFrame().locator(editor.selector).filter({ visible: true });
}

/** The fields that can be seen now, and what is in them. With `save`, only the ones that this button sends. */
export async function look(page: Page, editors: readonly Editor[], save?: Locator): Promise<Seen[]> {
  const seen: Seen[] = await page.locator(FIELDS).evaluateAll(describe, save ? await save.elementHandle() : null);
  for (const editor of editors) {
    const frames = editor.frame === undefined ? [undefined] : await page.locator(editor.frame).filter({ visible: true }).evaluateAll((all) =>
      all.map((one, index) => {
        const uniqueId = one.id && all.filter((other) => other.id === one.id).length === 1;
        return { index, identity: uniqueId ? `id:${one.id}` : `index:${index}`, selector: uniqueId ? `iframe#${CSS.escape(one.id)}` : undefined };
      }),
    );
    for (const frame of frames) {
      const all = editorFields(page, editor, frame?.index, frame?.selector);
      const count = await all.count();
      if (frame !== undefined && !count) throw new Unchecked(`the ${editor.name} editor in frame ${frame.identity} is not ready`);
      for (let index = 0; index < count; index++) {
        const one = all.nth(index);
        // The iframe's body may exist well before the editor enables typing.
        if (frame !== undefined && !editor.fill && !(await one.isEditable({ timeout: 500 }).catch(() => false))) throw new Unchecked(`the ${editor.name} editor in frame ${frame.identity} is not ready`);
        const label = await one.evaluate((element) => (element.getAttribute("aria-label") ?? "").trim() || (element.getAttribute("data-placeholder") ?? "").trim());
        const value = editor.read ? await editor.read(one) : await one.innerText();
        const key = frame === undefined ? `${editor.name}|${index}` : `${editor.name}|frame:${JSON.stringify(frame.identity)}|${index}`;
        seen.push({ key, label: label || editor.name, name: "", index, tag: "editor", type: "", value, usable: true, required: false, leaveOut: "", options: [], limits: { min: "", max: "", step: "", length: -1 }, editor, ...(frame !== undefined && { frameIndex: frame.index, frameSelector: frame.selector }) });
      }
    }
  }
  return seen;
}

const slug = (label: string): string => label.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 30) || "text";
const two = (n: number): string => String(n).padStart(2, "0");

/** A day that fits the limits of the field. */
function dayFor(run: number, min: string, max: string): string {
  const day = 86_400_000;
  const [first, last] = [Date.parse(min.slice(0, 10)), Date.parse(max.slice(0, 10))];
  const days = (run % 300) + 1;
  let time = (Number.isNaN(first) ? Date.UTC(2031, 0, 1) : first) + days * day;
  if (!Number.isNaN(last) && time > last) time = Math.max(last - days * day, Number.isNaN(first) ? -Infinity : first);
  return new Date(time).toISOString().slice(0, 10);
}

/**
 * What to type. `run` makes it different each time, so that an older draft is not taken for this one.
 * Undefined when there is nothing to choose from.
 */
export function valueFor(seen: Seen, run: number, given?: string): string | undefined {
  const { tag, type, options, value, limits: { min, max, step, length } } = seen;
  if (type === "checkbox") return given ?? (seen.required ? "true" : String(value !== "true"));
  if (tag === "select" || tag === "radio") {
    if (given !== undefined) return options.find((one) => [one.value, one.text].includes(given))?.value;
    const others = options.filter((one) => one.usable && !one.on);
    return others[run % (others.length || 1)]?.value;
  }
  if (given !== undefined) return given;
  const day = (): string => dayFor(run, min, max);
  const text = ((): string => {
    switch (type) {
      case "email": return `lost-typing-${run}@example.com`;
      case "url": return `https://example.com/lost-typing-${run}`;
      case "tel": return `+1555010${two(run % 100)}`;
      case "date": return day();
      case "datetime-local": return `${day()}T10:${two(run % 60)}`;
      case "month": return day().slice(0, 7);
      case "week": return `2031-W${two(1 + (run % 52))}`;
      case "time": return `10:${two(run % 60)}`;
      case "color": return `#1122${(run % 256).toString(16).padStart(2, "0")}`;
      case "number": case "range": {
        const by = Number(step) || 1;
        const from = min === "" ? 0 : Number(min);
        const count = 1 + (run % (max === "" ? 90 : Math.max(1, Math.floor((Number(max) - from) / by))));
        const number = Number((from + count * by).toFixed(6));
        return String(String(number) === value ? from : number);
      }
      case "textarea": return `lost-typing-${slug(seen.label)}-${run}. This is a longer text. It is typed into the form, then something goes wrong, and then it should still be here.`;
      default: return `lost-typing-${slug(seen.label)}-${run}${seen.frameIndex === undefined ? "" : `-${slug(seen.editor!.name)}-${seen.frameIndex}-${seen.index}`}`;
    }
  })();
  // The number has to stay when the text is cut.
  return length >= 0 && text.length > length ? `lt${run}-${slug(seen.label)}`.slice(0, length) : text;
}

const kindOf = ({ tag, type }: Seen): Kind => (tag === "textarea" || tag === "editor" ? "long text" : type === "checkbox" ? "checkbox" : tag === "select" || tag === "radio" ? "choice" : "text");

/** How much somebody would have to type again. */
export const charactersOf = ({ kind, value }: Typed): number => (kind === "choice" || kind === "checkbox" ? 1 : value.length);

export const isSame = (a: string, b: string): boolean => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

async function enter(page: Page, seen: Seen, value: string): Promise<void> {
  const field = seen.tag === "editor" ? editorFields(page, seen.editor!, seen.frameIndex, seen.frameSelector).nth(seen.index) : page.locator(FIELDS).nth(seen.index);
  const options = { timeout: 3_000 };
  if (seen.tag === "editor") return seen.editor!.fill ? seen.editor!.fill(field, value) : field.fill(value, options);
  if (seen.tag === "select") return void (await field.selectOption(value, options));
  if (seen.type === "checkbox" || seen.tag === "radio") {
    const box = seen.tag === "radio" ? page.locator(FIELDS).nth(seen.options.find((one) => one.value === value)!.index) : field;
    const on = seen.tag === "radio" || value === "true";
    // Many designs hide the real box behind a drawn one, and only the label can be clicked.
    return box.setChecked(on, { timeout: 1_500 }).catch(async () => {
      await box.evaluate((element) => ((element as HTMLInputElement).labels?.[0] ?? (element as HTMLElement)).click());
      if ((await box.isChecked()) !== on) throw new Error("it could not be ticked");
    });
  }
  await field.fill(value, options);
}

export interface Filled {
  typed: Typed[];
  leftOut: FormResult["leftOut"];
}

/** Fill every field of the form, also the ones that only appear because of an earlier one. */
export async function fill(page: Page, form: Form, editors: readonly Editor[], save: Locator, run: number): Promise<Filled> {
  const leftOut = new Map<string, FormResult["leftOut"][number]>();
  const typed = new Map<string, { seen: Seen; value: string }>();
  const done = new Set<string>();
  const samples = Object.entries(form.values ?? {}).map(([given, value]) => ({ given, name: given.trim().toLowerCase(), value }));
  const unused = new Set(samples);
  while (done.size < MOST_FIELDS) {
    const seen = (await look(page, editors, save)).find(({ key }) => !done.has(key));
    if (!seen) break;
    done.add(seen.key);
    const sample = samples.find(({ name }) => name === seen.label.toLowerCase() || (seen.name !== "" && name === seen.name.toLowerCase()));
    if (sample) unused.delete(sample);
    const leave = (reason: string): void => void leftOut.set(seen.key, { field: seen.label, reason });
    if (seen.leaveOut) leave(seen.leaveOut);
    if ((seen.leaveOut && !sample) || !seen.usable) continue;
    const value = valueFor(seen, run, sample?.value);
    if (value === undefined) {
      if (sample) throw new Unchecked(`"${seen.label}" has no choice "${sample.value}"`);
      leave("there is nothing else to choose");
      continue;
    }
    try {
      await enter(page, seen, value);
      // A value that was there before would also be there without being kept.
      if (seen.leaveOut === "" && !isSame(value, seen.value)) typed.set(seen.key, { seen, value });
    } catch (error) {
      leave(`nothing could be typed: ${(error as Error).message.split("\n")[0]!.replace(/^locator\.\w+: /, "")}`);
    }
  }
  if (unused.size) throw new Unchecked(`there is no field ${[...unused].map(({ given }) => JSON.stringify(given)).join(" or ")}, which is in "values"`);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  return { typed: [...typed.values()].map(({ seen, value }) => ({ key: seen.key, label: seen.label, name: seen.name, kind: kindOf(seen), ...(seen.frameIndex !== undefined && { framed: true }), value, text: seen.options.find((one) => one.value === value)?.text ?? "" })), leftOut: [...leftOut.values()] };
}

/** Rich text editors that no plugin takes care of. Saying nothing about them would look like they are fine. */
export async function unknownEditors(page: Page, editors: readonly Editor[]): Promise<FormResult["leftOut"]> {
  const labels = await page.locator('[contenteditable=""], [contenteditable=true], [contenteditable=plaintext-only], iframe[id$="_ifr"]').filter({ visible: true }).evaluateAll(
    (all, { known, frames }) => all.filter((one) => !known.some((selector) => one.matches(selector) || one.closest(selector) || one.querySelector(selector)) &&
      !(one.tagName === "IFRAME" && frames.some((selector) => one.matches(selector)))).map((one) => (one.getAttribute("aria-label") ?? "").trim() || "Text editor"),
    { known: editors.filter(({ frame }) => frame === undefined).map(({ selector }) => selector).filter((selector) => !selector.includes("=") || selector.includes("[")),
      frames: editors.flatMap(({ frame }) => frame === undefined ? [] : [frame]) },
  );
  return labels.map((field) => ({ field, reason: "a rich text editor needs a plugin" }));
}
