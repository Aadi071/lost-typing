import { afterAll, expect, test } from "vitest";
import { app, cleanUp, DRAFT, page, run } from "./fixture.js";

afterAll(cleanUp);
const only = (...problems: string[]) => ({ problems });

test("a save that has to fail never reaches the server, also when the app saves by itself", async () => {
  const autosave = 'form.addEventListener("input", () => fetch("/api/draft", { method: "PUT", body: form.title.value }).catch(() => {}));';
  const { url, writes } = await app(page({ script: autosave }));
  const { results, code } = await run(url, { config: only("save-fails") });
  expect([results, code]).toEqual([{ Title: { "save-fails": "kept" } }, 0]);
  expect(writes()).toEqual([]);
});

test("text that is lost in only one of the two ways", async () => {
  const [offline, refused] = await Promise.all([page({ failed: "form.reset()" }), page({ refused: "form.reset()" })].map(async (html) => run((await app(html)).url, { config: only("save-fails") })));
  for (const { results, code } of [offline!, refused!]) expect([results, code]).toEqual([{ Title: { "save-fails": "lost" } }, 1]);
  expect(offline!.problem("save-fails").details).toEqual(["with no connection: Title lost"]);
  expect(refused!.problem("save-fails").details).toEqual(["with error 500: Title lost"]);
});

test("every problem starts with a newly filled form, and a draft on the server counts as kept", async () => {
  let draft = "";
  const html = page({ script: 'fetch("/api/draft").then((answer) => answer.json()).then(({ draft }) => { form.title.value = draft; }); form.addEventListener("input", () => fetch("/api/draft", { method: "PUT", body: form.title.value }));' });
  const { url, writes } = await app(html, ({ path, method, body }) => {
    if (path !== "/api/draft") return undefined;
    if (method === "PUT") draft = body as string;
    return { json: { draft } };
  });
  const { results } = await run(url, { config: only("refresh", "back") });
  expect(results).toEqual({ Title: { refresh: "kept", back: "kept" } });
  const typed = writes().map(({ body }) => body as string);
  expect(typed).toHaveLength(2);
  expect(typed[0]).toMatch(/^lost-typing-title-\d+$/);
  expect(typed[1]).not.toBe(typed[0]);
});

test("a value that the form does not accept, and one that it does", async () => {
  const { url } = await app(page({ fields: '<label>Code <input name="code" pattern="[A-Z]{3}"></label>' }));
  const [wrong, right, unknown] = await Promise.all([
    run(url, { config: only("save-fails") }),
    run(url, { config: only("save-fails"), form: { values: { code: "ABC" } } }),
    run(url, { config: only("save-fails"), form: { values: { Colour: "red" } } }),
  ]);
  expect([wrong.code, wrong.problem("save-fails").reason]).toEqual([2, 'the form does not accept what was typed into "Code". Give a value that it accepts with "values"']);
  expect(right.results).toEqual({ Code: { "save-fails": "kept" } });
  expect(unknown.problem("save-fails").reason).toBe('there is no field "Colour", which is in "values"');
});

test("a normal HTML form without a connection: Back when it is sent to another address, or else Reload", async () => {
  const plain = (action: string): string => `<!doctype html><form method="post" action="${action}"><label>Title <input name="title"></label><button>Save</button></form>`;
  const [other, own] = await Promise.all(["/api/save", ""].map(async (action) => {
    const { url, writes } = await app(plain(action));
    return { ...(await run(url, { config: only("save-fails") })), sent: writes() };
  }));
  expect([other!.results, other!.code, other!.sent]).toEqual([{ Title: { "save-fails": "after-back" } }, 0, []]);
  expect([own!.results, own!.code, own!.sent]).toEqual([{ Title: { "save-fails": "after-reload" } }, 0, []]);
});

test("a second button to press after Save", async () => {
  const { url } = await app(page({ submit: 'form.insertAdjacentHTML("afterend", "<div role=dialog>Really save? <button id=yes>Yes</button></div>"); document.querySelector("#yes").onclick = send' }));
  const [asked, answered] = await Promise.all([run(url, { config: only("save-fails") }), run(url, { config: only("save-fails"), form: { confirm: "Yes" } })]);
  expect(asked.problem("save-fails").reason).toBe('Save opened a dialog: "Really save? Yes". Name the button to press in it with "confirm"');
  expect(answered.results).toEqual({ Title: { "save-fails": "kept" } });
});

test("a Save button that is missing, or there twice", async () => {
  const html = page({ button: '<button name="a">Store</button><button name="b">Store</button><button type="button">Help</button>' });
  const { url } = await app(html);
  const [missing, twice, chosen] = await Promise.all([undefined, "Store", "css=button[name=b]"].map((save) => run(url, { config: only("save-fails"), form: save === undefined ? {} : { save } })));
  expect(missing!.problem("save-fails").reason).toMatch(/^there is no button "Save" on \/edit\. Name one of these with "save": /);
  expect(twice!.problem("save-fails").reason).toContain('there are 2 buttons "Store"');
  expect(chosen!.results).toEqual({ Title: { "save-fails": "kept" } });
});

test("the browser asks whether to bring a draft back", async () => {
  const script = 'const old = localStorage.getItem("draft"); if (old && confirm("Restore your draft?")) form.title.value = old; form.addEventListener("input", () => localStorage.setItem("draft", form.title.value));';
  expect((await run((await app(page({ script }))).url, { config: only("refresh") })).results).toEqual({ Title: { refresh: "offered" } });
});

test("a button that only looks like it brings a draft back does not count", async () => {
  // A form without a script would get its text back from the browser after Back.
  const script = 'form.insertAdjacentHTML("afterend", "<button type=button>Restore draft</button>");';
  const { results, code } = await run((await app(page({ script }))).url, { config: { ...only("refresh"), failOn: ["refresh"] } });
  expect([results, code]).toEqual([{ Title: { refresh: "lost" } }, 1]);
});

test("fields that nobody expects to be kept, and editors that are not supported", async () => {
  const fields = `<label>Title <input name="title"></label><label>Secret <input type="password"></label><label>Card <input autocomplete="cc-number"></label>
    <label>File <input type="file"></label><label>City <input role="combobox"></label><div contenteditable="true" aria-label="Story"></div><label>Fixed <input value="x" readonly></label>`;
  const { form } = await run((await app(page({ fields, script: DRAFT }))).url, { config: only("refresh") });
  expect(form.fields.map(({ field }) => field)).toEqual(["Title"]);
  expect(form.leftOut.map(({ field }) => field)).toEqual(["Secret", "Card", "File", "City", "Story"]);
});
