# lost-typing

Check that your forms keep what people typed when something goes wrong.

Someone writes for twenty minutes and presses Save. The session has expired, the app shows the login page, and the text is gone. No test fails, because every test saves right away.

```
$ npx lost-typing

                Save fails   Session ends   Refresh      Back
/tickets/new    LOST         after Back     LOST         kept
    Back: left with the link "Home"

/articles/new
  Title         kept         kept           kept         kept
  Body          kept         after Back     LOST         kept
    Back: left with the link "Home"

/letters/new    kept         offered        offered      kept
    Back: left with the link "Home"

offered: not in the field, but the page shows the text or offers to bring it back
after Back: the text is only there after pressing Back

2 forms lose text. Worst: /tickets/new, "What happened?" (long text).
Refresh does not count for the exit code. "failOn" in the config file changes that.
```

> **It types into your forms and presses Save.** Use an app on your own computer with test data. Other addresses are refused, unless you name the host.

## Use it

You need Node 22.12 or newer, and [Playwright](https://playwright.dev) 1.51 or newer in your project:

```sh
npm install -D @playwright/test
npx playwright install chromium
```

Start your app, and give it a page with a form:

```sh
npx lost-typing http://localhost:3000/contact --save "Send"
```

For more forms, and for forms behind a login, write `lost-typing.config.json`, and run `npx lost-typing`:

```json
{
  "baseUrl": "http://localhost:3000",
  "login": "tests/login.mjs",
  "forms": [
    { "page": "/articles/new", "save": "Publish" },
    { "page": "/contact", "save": "Send" }
  ]
}
```

`tests/login.mjs` signs in with a test account:

```js
export default async (page) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill("test@example.com");
  await page.getByLabel("Password").fill("secret");
  await page.getByRole("button", { name: "Sign in" }).click();
};
```

It is used a second time after the session has ended, on the login page where the app has sent the user. `page.goto` does nothing then, so that the way back is the one of your app.

| Option | Meaning |
|---|---|
| `-s, --save` | Name of the button. Default: `Save`, or else the only button that sends a form |
| `-l, --login` | A module that signs in |
| `-p, --problem` | Only this problem: `save-fails`, `session-ends`, `refresh` or `back`. Can be given several times |
| `-c, --config` | Another config file |
| `--base-url` | Use this instead of `baseUrl` in the config file |
| `--allow-host` | Also run on this host, such as a test server or a container |
| `-f, --format` | `text`, `json`, or `github` (job summary and pull request comment) |
| `--headed` | Show the browser |

A form takes about a minute, or a little longer when signing in is part of it.

The exit code is 0 when nothing was lost, 1 when text was lost, and 2 when a form could not be checked. Only the problems in `failOn` count, which are `save-fails` and `session-ends` unless you change it. Most apps lose text on Refresh, so Refresh and Back are only shown. JSON output follows [`schema/report.schema.json`](schema/report.schema.json).

### In GitHub Actions

```yaml
name: Lost text
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  lost-typing:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: npm ci
      - run: npx playwright install --with-deps chromium
      - run: npm run start:test & npx wait-on http://localhost:3000
      - run: npx lost-typing --format github
        env:
          GITHUB_TOKEN: ${{ github.token }}
```

One comment is kept up to date, and none is made when nothing is wrong. Pull requests from forks may not write comments, so for those the result is in the job summary only. Use the `pull_request` trigger; `pull_request_target` is refused.

## What it does

For each form and each problem, in a new window:

1. Open the page and wait two seconds, because nobody types right away. Fill every field with a text that was never used before, and wait two seconds again, so that the app can save a draft.
2. Make one thing go wrong.
3. Go back like a user would: stay on the form, sign in again, or press Back.
4. Look for the text.

| Problem | How it is caused |
|---|---|
| Save fails | The request is answered with error 500, and in a second try there is no connection. It never reaches your server |
| Session ends | Cookies and tokens from signing in are removed, then Save is pressed |
| Refresh | The page is loaded again |
| Back | A link of the app is clicked, then Back is pressed |

| Result | Meaning |
|---|---|
| `kept` | The text is in the field |
| `offered` | It is not in the field, but the page shows it or has a button that brings it back. The button is pressed, to be sure |
| `after Back` | It is only there after pressing Back, before or after signing in again |
| `after Reload` | The browser shows its own error page. Back leads past the form, and only reloading sends the text again. This happens without a connection, when a normal HTML form is sent to its own address |
| `warned` | It is gone, but there was a question before leaving |
| `LOST` | It is gone |
| `–` | There is no session that could end |
| `?` | It could not be checked. The reason is below the form |

It is `?` and not `kept` when the problem did not really happen: when Save still works after the session was removed, when the form does not accept what was typed, or when Save sends nothing.

## Config

| Setting | Meaning |
|---|---|
| `baseUrl` | Such as `http://localhost:3000` |
| `forms` | See below |
| `login` | A module that signs in. Without it, "Session ends" is left out |
| `problems` | Names of the problems to check. Default: all |
| `failOn` | The problems that count for the exit code. Default: `["save-fails", "session-ends"]` |
| `plugins` | [Problems and editors of your own](docs/plugins.md) |
| `wait` | How long to wait before typing, and again so that the app can save a draft, in milliseconds. Default: 2000 |
| `browser` | `chromium` (default), `chrome` or `msedge` |
| `timeout` | How long to wait for a page or an answer, in milliseconds. Default: 15000 |

Each form has:

| Setting | Meaning |
|---|---|
| `page` | The page with the form |
| `save` | Name of the button, or a selector such as `"css=#save"` |
| `confirm` | Name of the button to press after Save |
| `ready` | A selector to wait for, when the form needs longer than the page |
| `values` | What to type, by label or name, for fields that only accept certain values: `{ "Phone": "+1 555 0100" }` |
| `restore` | Name of the button that brings a draft back, when it is not in English |

## Safety

- Only `localhost`, `127.x.x.x`, `0.0.0.0` and `[::1]` are allowed. An address in your local network is not, because others may use that server. `--allow-host` is an option of the command and not a setting, so nobody runs it on a server by accident.
- A page on your computer can still talk to a server that others use. Requests that would change something there are stopped.
- **"Session ends" saves data** when your server accepts the request without a session. That is normal for a public form, such as a contact form, so one message can really be sent. Use `--problem` or `problems` to leave it out. With "Refresh" and "Back", a draft that your app saves on the server is really saved.
- Passwords and payment details are never typed, unless you give them in `values`.

## Limits

- You list the pages. It does not find them by itself.
- One page with one Save button. No forms with several steps, and no uploads.
- Rich text editors need a [plugin](docs/plugins.md). There is an example for ProseMirror and Tiptap. Without one, they are listed as not checked.
- A login in a popup, and forms that are sent through a WebSocket, could not be checked.
- Only browsers that are built on Chromium.

## Other tools

[frontend-chaos](https://github.com/celljuke/frontend-chaos) breaks much more than forms: slow and failed requests, layouts, keyboard focus, labels. Its README also lists lost form text and expired sessions, with other saves in a scenario that you write. Use it for a broad look at a page. lost-typing only answers one question, for many forms in one table: is the text still there after the way back, including signing in again, Refresh and Back?

[noop-save](https://github.com/Aadi071/noop-save) opens edit forms, presses Save without typing, and checks that nothing changed.

## Try it on the sample app

[`sample-app`](sample-app/server.mjs) has eight forms that keep or lose text, each in its own way:

```sh
git clone https://github.com/Aadi071/lost-typing && cd lost-typing
npm ci && npm run build && npx playwright install chromium
npm run sample                                              # in one terminal
node dist/cli.js -c sample-app/lost-typing.config.json      # in another
```

## Contributing

Bug reports, ideas and plugins are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[MIT](LICENSE)
