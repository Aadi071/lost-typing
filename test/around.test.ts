import { readFileSync } from "node:fs";
import path from "node:path";
import { Ajv } from "ajv";
import { afterAll, expect, test } from "vitest";
import { app, cleanUp, cli, DRAFT, folder, page, ROOT, run } from "./fixture.js";

afterAll(cleanUp);

test("an app that only notices changes after the page has been open for a while", async () => {
  const late = `let first; setTimeout(() => (first = form.title.value), 900);
    setInterval(() => { if (first !== undefined && form.title.value !== first) localStorage.setItem("draft", form.title.value); }, 100);
    form.title.value = localStorage.getItem("draft") ?? "";`;
  const { results } = await run((await app(page({ script: late }))).url, { config: { problems: ["refresh"], wait: 1_200 } });
  expect(results).toEqual({ Title: { refresh: "kept" } });
});
const FAST = { wait: 300, timeout: 10_000 };

test("an address that is not this computer stops before anything is opened", async () => {
  const { url, asked } = await app(page());
  for (const config of [{ baseUrl: "https://example.com" }, { baseUrl: "http://192.168.7.7" }, { forms: [{ page: "/edit" }, { page: "https://example.com/edit" }] }]) {
    expect((await run(url, { config })).error).toContain("is not this computer, and lost-typing types into forms and presses Save. Nothing was opened.");
  }
  expect(asked).toEqual([]);
});

test("a local page that saves to another host: the request is stopped, and that is said", async () => {
  const html = page({ submit: 'fetch("https://api.example.invalid/item", { method: "POST", body: form.title.value }).catch(() => {})' });
  const login = "export default async (page) => { await page.goto('/other'); }";
  const { problem } = await run((await app(html)).url, { config: { problems: ["session-ends"], login: "in.mjs" }, files: { "in.mjs": login } });
  expect(problem("session-ends").reason).toBe("POST /item got no answer. A save to another host is stopped, unless you name it with --allow-host");
});

test("only the problems in failOn count", async () => {
  const { url } = await app(page({ failed: "form.reset()", script: 'form.autocomplete = "off";' }));
  const problems = ["save-fails", "refresh"];
  const codes = await Promise.all([["save-fails"], ["refresh"], ["session-ends"], []].map(async (failOn) => (await run(url, { config: { problems, failOn } })).code));
  expect(codes).toEqual([1, 1, 0, 0]);
  expect((await run(url, { config: { failOn: ["save-failed"] } })).error).toBe('"failOn": there is no problem "save-failed". There are: save-fails, session-ends, refresh, back');
});

test("the example with two tabs finds a draft that another tab overwrites", async () => {
  const tabs = path.join(ROOT, "examples/two-tabs.mjs");
  const own = DRAFT.replaceAll("localStorage", "sessionStorage");
  const [shared, separate] = await Promise.all([DRAFT, own].map(async (script) => run((await app(page({ script }))).url, { config: { plugins: [tabs], problems: ["refresh", "two-tabs"] } })));
  expect(shared!.results).toEqual({ Title: { refresh: "kept", "two-tabs": "lost" } });
  expect(separate!.results).toEqual({ Title: { refresh: "kept", "two-tabs": "kept" } });
  expect(shared!.report!.problems.at(-1)).toEqual({ name: "two-tabs", title: "Two tabs" });
});

test("the example with an editor types into it and reads it", async () => {
  const fields = '<label>Title <input name="title"></label><div class="ProseMirror" contenteditable="true" aria-label="Story"></div>';
  const script = 'const editor = document.querySelector(".ProseMirror"); editor.textContent = localStorage.getItem("story") ?? ""; editor.addEventListener("input", () => localStorage.setItem("story", editor.textContent));';
  const { results, form } = await run((await app(page({ fields, script }))).url, { config: { plugins: [path.join(ROOT, "examples/prosemirror.mjs")], problems: ["refresh"] } });
  expect(results).toEqual({ Title: { refresh: "lost" }, Story: { refresh: "kept" } });
  expect(form.leftOut).toEqual([]);
});

test("a plugin that is not one", async () => {
  const { url } = await app(page());
  expect((await run(url, { config: { plugins: ["x.mjs"] }, files: { "x.mjs": "export default { name: 'x' }" } })).error).toContain("x.mjs is not a plugin.");
});

test("a page that does not exist, and one without a form", async () => {
  const { url } = await app(page());
  const problems = ["refresh"];
  const [gone, empty] = await Promise.all(["/nothing", "/other"].map((where) => run(url, { config: { problems, failOn: problems, forms: [{ page: where }] } })));
  expect([gone!.code, gone!.problem("refresh").reason]).toEqual([2, "the page answered 404"]);
  expect([empty!.code, empty!.problem("refresh").reason]).toEqual([2, 'there is no button "Save" on /other. It has no buttons']);
});

test("the command: one page, text output, and a path that Git Bash has changed", async () => {
  const { url } = await app(page({ failed: "form.reset()" }));
  const dir = folder({ "lost-typing.config.json": JSON.stringify(FAST) });
  const { code, stdout, stderr } = await cli(["C:/Program Files/Git/edit", "--base-url", url, "--save", "Save", "-p", "save-fails"], dir, { MSYSTEM: "MINGW64" });
  expect(stderr).toContain("Use test data only");
  expect(stdout).toMatch(/^ +Save fails\n\/edit +LOST\n/);
  expect(stdout).toContain('1 form loses text. Worst: /edit, "Title" (text).');
  expect(code).toBe(1);
});

test("the JSON report follows its schema", async () => {
  const schema = JSON.parse(readFileSync(path.join(ROOT, "schema/report.schema.json"), "utf8")) as object;
  const validate = new Ajv().compile(schema);
  const { url } = await app(page({ fields: '<label>Title <input name="title"></label><label>Secret <input type="password"></label>' }));
  const { report } = await run(url, { config: { problems: ["save-fails", "session-ends", "refresh"], forms: [{ page: "/edit" }, { page: "/nothing" }] } });
  expect(report!.forms.flatMap(({ problems }) => problems.map(({ status }) => status))).toEqual(expect.arrayContaining(["checked", "unchecked", "not-needed"]));
  expect(validate(report), JSON.stringify(validate.errors)).toBe(true);
});

test("wrong use", async () => {
  const dir = folder();
  const [none, alone, unknown, format, help] = await Promise.all([[], ["--save", "x"], ["--formats", "x"], ["--format", "x"], ["--help"]].map((args) => cli(args, dir)));
  expect([none!.code, none!.stderr]).toEqual([2, expect.stringContaining("There is no form to check")]);
  expect(alone!.stderr).toContain("--save needs the address of a page");
  expect([unknown!.code, unknown!.stderr]).toEqual([2, expect.stringContaining("Unknown option '--formats'")]);
  expect(format!.stderr).toContain("Unknown format: x");
  expect([help!.code, help!.stdout]).toEqual([0, expect.stringContaining("Usage:")]);
});

test("a framed editor plugin distinguishes two delayed editors and restores only the saved draft", async () => {
  const fields = '<label>Title <input name="title"></label><iframe id="story_ifr" src="/story"></iframe><iframe id="summary_ifr" src="/summary"></iframe>';
  const { url } = await app(page({ fields }), ({ path }) => {
    if (path !== "/story" && path !== "/summary") return undefined;
    const label = path === "/story" ? "Story" : "Summary";
    return { html: `<!doctype html><body aria-label="${label}"><script>
      setTimeout(() => {
        document.body.contentEditable = "true";
        if (${path === "/story"}) {
          document.body.textContent = localStorage.getItem("story") ?? "";
          document.body.addEventListener("input", () => localStorage.setItem("story", document.body.textContent));
        }
      }, 800);
    </script></body>` };
  });
  const { results, form, problem } = await run(url, { config: { plugins: [path.join(ROOT, "examples/tinymce.mjs")], problems: ["refresh"] } });
  expect(problem("refresh").status).toBe("checked");
  expect(results).toEqual({ Title: { refresh: "lost" }, Story: { refresh: "kept" }, Summary: { refresh: "lost" } });
  expect(form.leftOut).toEqual([]);
});

test("a framed editor that never becomes ready is not reported as lost", async () => {
  const fields = '<label>Title <input name="title"></label><iframe id="story_ifr" src="/story"></iframe>';
  const { url } = await app(page({ fields }), ({ path }) => path === "/story" ? { html: '<!doctype html><body aria-label="Story"><script>document.body.contentEditable = "false";</script></body>' } : undefined);
  const plugin = 'export default {name:"framed", frame:"iframe[id$=_ifr]", selector:"body"};';
  const { results, problem } = await run(url, { config: { plugins: ["frame.mjs"], problems: ["refresh"], timeout: 2_500 }, files: { "frame.mjs": plugin } });
  expect(problem("refresh").status).toBe("unchecked");
  expect(problem("refresh").reason).toContain("framed");
  expect(results).toEqual({});
});

test("a framed editor that fails to load on return is not reported as lost", async () => {
  const fields = '<label>Title <input name="title"></label><iframe id="story_ifr" src="/story"></iframe>';
  const { url } = await app(page({ fields }), ({ path }) => path === "/story" ? { html: `<!doctype html><body aria-label="Story"><script>
    if (!localStorage.getItem("entered")) {
      document.body.contentEditable = "true";
      document.body.addEventListener("input", () => localStorage.setItem("entered", "yes"));
    }
  </script></body>` } : undefined);
  const plugin = 'export default {name:"framed", frame:"iframe[id$=_ifr]", selector:"body"};';
  const { results, problem } = await run(url, { config: { plugins: ["frame.mjs"], problems: ["refresh"], timeout: 2_500 }, files: { "frame.mjs": plugin } });
  expect(problem("refresh").status).toBe("unchecked");
  expect(problem("refresh").reason).toContain("Story");
  expect(results).toEqual({});
});

test("distinct framed editors with the same label keep their identities when frames change order", async () => {
  const fields = '<iframe id="first_ifr" src="/first"></iframe><iframe id="second_ifr" src="/second"></iframe>';
  const script = 'if (localStorage.getItem("first")) form.append(document.querySelector("#first_ifr"));';
  const { url } = await app(page({ fields, script }), ({ path }) => {
    if (path !== "/first" && path !== "/second") return undefined;
    return { html: `<!doctype html><body contenteditable="true" aria-label="Note"><script>
      if (${path === "/first"}) {
        document.body.textContent = localStorage.getItem("first") ?? "";
        document.body.addEventListener("input", () => localStorage.setItem("first", document.body.textContent));
      }
    </script></body>` };
  });
  const { form, problem } = await run(url, { config: { plugins: [path.join(ROOT, "examples/tinymce.mjs")], problems: ["refresh"] } });
  expect(problem("refresh").status).toBe("checked");
  expect(form.fields.map(({ field, results }) => [field, results.refresh])).toEqual([["Note", "kept"], ["Note", "lost"]]);
  expect(form.leftOut).toEqual([]);
});
