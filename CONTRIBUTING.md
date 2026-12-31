# Contributing

Thank you for helping. Small pull requests are the easiest to review.

## Set up

```sh
npm ci
npx playwright install chromium
npm test
npm run typecheck
```

Tests and type checks build first, because some tests run the built command. All tests take a few minutes, because they use real browsers; `npx vitest run test/unit.test.ts` takes a second.

## The two rules

**Never say "kept" or "lost" without knowing it.** When it is not certain that the problem really happened, the answer is "could not check", with a reason that helps.

**A form that is right must stay quiet.** A check with false alarms gets turned off. Before something is called lost, the tool has to go every way that a user would try.

## Where things are

| File | Job |
|---|---|
| `src/run.ts` | All forms and problems, plugins, and a new window for each |
| `src/check.ts` | One form and one problem, step by step |
| `src/fill.ts` | Finding the fields, and what to type |
| `src/press.ts` | Waiting for the form, and pressing Save |
| `src/problems/` | The four problems |
| `src/handle.ts` | What a problem can do: save, stop saves, end the session, leave, go back |
| `src/session.ts` | Signing in, ending the session, and signing in again |
| `src/return.ts` | The way back to the form |
| `src/look.ts` | Whether the text is there, or is offered |
| `src/watch.ts` | The requests of the page: which ones save something, and how they were answered |
| `src/guard.ts` | Which addresses may be touched |
| `src/browser.ts` | Starting the browser, with the Back cache that Playwright turns off |
| `src/config.ts` | The config file |
| `src/report.ts`, `src/github.ts` | Text, comment and job summary |

## Tests

`test/sample.ts` checks every page of the sample app with the real command. `save`, `session` and `around` have small apps for one case each. `unit` has the details. A bug fix needs a test that fails without it.

## Good first contributions

- A result that is wrong, or lost text that was missed
- A [plugin](docs/plugins.md) for another editor, such as CKEditor, Quill or TinyMCE
- The name of a button that brings a draft back in your app, for `src/look.ts`
