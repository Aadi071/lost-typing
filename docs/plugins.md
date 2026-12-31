# Writing a plugin

A plugin adds a problem, or teaches the tool to type into an editor. It is a module whose default export is one of them, or a list. It runs with the rights of the command, so only use plugins that you trust.

```json
{
  "baseUrl": "http://localhost:3000",
  "plugins": ["./two-tabs.mjs", "./prosemirror.mjs"],
  "forms": [{ "page": "/articles/new", "save": "Publish" }]
}
```

## A problem

```ts
interface Problem {
  name: string;
  title?: string;
  way?: string;
  prepare?(page: Page, form: FormHandle): Promise<void>;
  cause(page: Page, form: FormHandle): Promise<void>;
  happened(page: Page, form: FormHandle): Promise<boolean | string>;
}
```

**`name`** is used in `problems` and `failOn`, and **`title`** in the table.

**`cause`** gets the page when the form is filled, and makes something go wrong. Afterwards the tool goes back like a user and looks for the text, so a plugin does not do that.

**`happened`** returns `true` when the problem really happened. Return a text with the reason when it did not. The report then says "could not check", and not "kept".

**`prepare`** runs before the page is opened, for example to stop requests.

**`way`** tells apart two problems with the same name. They share a column, which shows the worse result.

`form` can do these things:

| | |
|---|---|
| `save()` | Press Save, and wait until everything it started is done |
| `stopSaves("error 500")`, `stopSaves("no connection")` | Use it in `prepare`. From the first typed letter on, nothing is saved |
| `endSession()` | Remove the cookies and tokens that came from signing in |
| `leave()`, `back()` | Click a link of the app, and press Back |
| `onLoginPage()` | Whether the app asks to sign in |
| `url` | Address of the page, just before the problem |
| `writes` | What was sent since the last `save()`, with the status |
| `trouble` | Why the last `save()` sent nothing |

[`examples/two-tabs.mjs`](../examples/two-tabs.mjs) is a small, complete example.

## An editor

Rich text editors are not normal fields. Without a plugin, they are listed as "not checked".

```ts
interface Editor {
  name: string;
  selector: string;
  frame?: string;
  fill?(editor: Locator, text: string): Promise<void>;
  read?(editor: Locator): Promise<string>;
}
```

**`selector`** finds the part that people type in. **`fill`** and **`read`** are only needed when Playwright's `fill`, or the text that can be seen, is not right for the editor.

[`examples/prosemirror.mjs`](../examples/prosemirror.mjs) is for ProseMirror and Tiptap.

For editors in iframes (for example TinyMCE in classic mode), **`frame`** is an optional CSS selector for the iframe. The editor selector is then evaluated inside each matching frame. The tool waits until the editor can be typed into; if it cannot be checked after returning, it does not report its text as lost. Use a stable iframe ID to distinguish editors. See [the TinyMCE example](../examples/tinymce.mjs).
