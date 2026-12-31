import { describe, expect, test } from "vitest";
import { parseConfig } from "../src/config.js";
import { valueFor, type Seen } from "../src/fill.js";
import { address, mayTouch } from "../src/guard.js";
import { exitCode, headline, markdown, text } from "../src/report.js";
import type { FormResult, Outcome, Report } from "../src/types.js";

const seen = (more: Partial<Omit<Seen, "limits">> & { limits?: Partial<Seen["limits"]> } = {}): Seen => ({
  key: "k", label: "Title", name: "title", index: 0, tag: "input", type: "text", value: "", usable: true, required: false, leaveOut: "", options: [], ...more,
  limits: { min: "", max: "", step: "", length: -1, ...more.limits },
});
const choice = (value: string, on = false, usable = true) => ({ index: 0, value, text: value.toUpperCase(), on, usable });

describe("what is typed", () => {
  test.for<[string, Parameters<typeof seen>[0], RegExp]>([
    ["text", {}, /^lost-typing-title-1234$/],
    ["a label in another alphabet", { label: "Название *" }, /^lost-typing-название-1234$/],
    ["long text", { tag: "textarea", type: "textarea" }, /^lost-typing-title-1234\. This/],
    ["email", { type: "email" }, /^lost-typing-1234@example\.com$/],
    ["url", { type: "url" }, /^https:\/\/example\.com\/lost-typing-1234$/],
    ["time", { type: "time" }, /^10:34$/],
    ["color", { type: "color" }, /^#[\da-f]{6}$/],
    ["a short field keeps the number", { limits: { length: 8 } }, /^lt1234-t$/],
    ["number", { type: "number", limits: { min: "5", max: "7", step: "1" } }, /^[67]$/],
    ["number with steps", { type: "number", limits: { min: "0", max: "1", step: "0.25" } }, /^(0\.25|0\.5|0\.75|1)$/],
    ["a day before the last one", { type: "date", limits: { max: "2020-01-01" } }, /^201\d-\d\d-\d\d$/],
    ["a day in a small range", { type: "date", limits: { min: "2026-01-01", max: "2026-01-03" } }, /^2026-01-0[123]$/],
    ["another choice", { tag: "select", options: [choice("", false, false), choice("a", true), choice("b")] }, /^b$/],
    ["a checkbox is turned around", { type: "checkbox", value: "true" }, /^false$/],
    ["a required checkbox is ticked", { type: "checkbox", value: "true", required: true }, /^true$/],
  ])("%s", ([, field, expected]) => {
    expect(valueFor(seen(field), 1234)).toMatch(expected);
  });

  test("a value from the config, and a list with nothing else to choose", () => {
    const list = seen({ tag: "select", options: [choice("a", true), choice("b")] });
    expect(valueFor(seen(), 1, "mine")).toBe("mine");
    expect(valueFor(list, 1, "B")).toBe("b");
    expect(valueFor(list, 1, "z")).toBeUndefined();
    expect(valueFor(seen({ tag: "select", options: [choice("a", true)] }), 1)).toBeUndefined();
  });

  test("two runs never type the same", () => {
    for (const type of ["text", "email", "url", "date"]) expect(valueFor(seen({ type }), 1001)).not.toBe(valueFor(seen({ type }), 1002));
  });
});

const TITLES = { "save-fails": "Save fails", refresh: "Refresh" };
type Row = [field: string, characters: number, save: Outcome | undefined, refresh: Outcome | undefined];
const form = (page: string, rows: Row[], reason = ""): FormResult => ({
  page, leftOut: [],
  fields: rows.map(([field, characters, save, refresh]) => ({ field, kind: "text", characters, results: { ...(save && { "save-fails": save }), ...(refresh && { refresh }) } })),
  problems: Object.entries(TITLES).map(([name, title]) => ({ name, title, status: reason && name === "save-fails" ? "unchecked" : "checked", reason: name === "save-fails" ? reason : "", details: [] })),
});
const report = (...forms: FormResult[]): Report => ({ baseUrl: "http://localhost", problems: Object.entries(TITLES).map(([name, title]) => ({ name, title })), failOn: ["save-fails"], forms, notes: [] });

describe("the report", () => {
  test("one table, with one line for a form whose fields are all the same", () => {
    const shown = text(report(form("/a", [["Title", 10, "kept", "kept"], ["Body", 90, "lost", "after-back"]]), form("/b", [["X", 5, "kept", "lost"], ["Y", 5, "kept", "lost"]])));
    expect(shown.split("\n")).toEqual([
      "/a        Save fails   Refresh",
      "  Title   kept         kept",
      "  Body    LOST         after Back",
      "",
      "/b        kept         LOST",
      "",
      "after Back: the text is only there after pressing Back",
      "",
      '2 forms lose text. Worst: /a, "Body" (text).',
      'Refresh does not count for the exit code. "failOn" in the config file changes that.',
    ]);
  });

  test("a long result does not touch the next one", () => {
    expect(text(report(form("/a", [["T", 5, "after-reload", "lost"]]))).split("\n").slice(0, 2)).toEqual([
      "     Save fails     Refresh",
      "/a   after Reload   LOST",
    ]);
  });

  test("the last line and the exit code", () => {
    const cases: [Report, string, number][] = [
      [report(form("/a", [["T", 5, "kept", "offered"]])), "No text was lost in 1 form", 0],
      [report(form("/a", [["T", 5, "kept", "warned"]])), "No text was lost without a question first in 1 form", 0],
      [report(form("/a", [["T", 5, "kept", "lost"]])), '1 form loses text. Worst: /a, "T" (text)', 0],
      [report(form("/a", [["T", 5, "lost", "kept"]])), '1 form loses text. Worst: /a, "T" (text)', 1],
      [report(form("/a", [["T", 5, undefined, "kept"]], "why")), "1 form could not be checked completely", 2],
      // Lost text is certain, so it counts more than something that is not known.
      [report(form("/a", [["T", 5, undefined, "kept"]], "why"), form("/b", [["T", 5, "lost", "kept"]])), '1 form loses text. Worst: /b, "T" (text). 1 form could not be checked completely', 1],
    ];
    for (const [given, line, code] of cases) expect([headline(given), exitCode(given)]).toEqual([line, code]);
  });

  test("text from the app cannot add markup to a comment, or hide something", () => {
    const evil = "a | b\n`x` @me <img src=x>\u202e";
    const shown = markdown(report(form("/a", [[evil, 5, "lost", "kept"], ["T", 5, "kept", "kept"]])));
    expect(shown).toContain("| `/a` `` a \\| b `x` @me <img src=x>\\u{202e} `` | **LOST** | kept |");
    expect(text(report(form("/a", [["\u001b[31mred", 5, "lost", "kept"], ["T", 5, "kept", "kept"]])))).not.toContain("\u001b");
  });

  test("a very long comment is cut to what GitHub accepts", () => {
    const long = markdown(report(...Array.from({ length: 50 }, (_, i) => form(`/${i}`, [["T", 5, "lost", "kept"]]))), 1_000);
    expect(long.length).toBeLessThan(1_000);
    expect(long).toContain("50 forms lose text.");
    expect(long).toContain("too long for a comment");
  });
});

describe("the config file", () => {
  test("defaults, a byte order mark, and $schema", () => {
    expect(parseConfig('\uFEFF{ "$schema": "x", "forms": [{ "page": "/a" }] }')).toEqual({ forms: [{ page: "/a" }], failOn: ["save-fails", "session-ends"], plugins: [], wait: 2000, browser: "chromium", timeout: 15_000 });
  });

  test.for([
    ["{", "is not valid JSON"],
    ["[]", "it must be an object"],
    ['{ "form": [] }', 'unknown setting "form"'],
    ['{ "toString": 1 }', 'unknown setting "toString"'],
    ['{ "browser": "firefox" }', '"browser" must be one of: chromium, chrome, msedge'],
    ['{ "timeout": 5 }', '"timeout" must be a number of milliseconds, 1000 or more'],
    ['{ "forms": [{ "save": "x" }] }', 'form 1 needs a "page"'],
    ['{ "forms": [{ "page": "/a", "values": { "x": 1 } }] }', 'form /a: "values" must be an object'],
  ])("%s", ([given, message]) => {
    expect(() => parseConfig(given!)).toThrow(message);
  });
});

describe("which addresses may be used", () => {
  test.for<[string, boolean]>([
    ["http://localhost:3000", true], ["http://app.localhost", true], ["http://127.0.0.1", true], ["http://[::1]:80", true], ["blob:http://x", true],
    ["http://192.168.0.5", false], ["https://example.com", false], ["http://localhost.example.com", false], ["wss://example.com", false],
  ])("%s", ([given, expected]) => {
    expect(mayTouch(new URL(given), [])).toBe(expected);
  });

  test("a host that is named, with and without its port", () => {
    expect(mayTouch(new URL("http://test.example.com:81"), ["Test.Example.com"])).toBe(true);
    expect(mayTouch(new URL("http://test.example.com:81"), ["test.example.com:82"])).toBe(false);
    expect(() => address("/a", undefined, [])).toThrow("is not a full address");
    expect(() => address("file:///etc/passwd", undefined, [])).toThrow("Not a web address");
  });
});
