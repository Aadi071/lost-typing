import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Browser, BrowserType } from "@playwright/test";
import type { Config } from "./config.js";
import { SetupError } from "./types.js";

type Playwright = { chromium: BrowserType };

/** The Playwright of the project, so that its version and its browsers are used. */
async function findPlaywright(dir: string): Promise<Playwright> {
  for (const from of [path.join(path.resolve(dir), "lost-typing.js"), import.meta.url]) {
    for (const name of ["@playwright/test", "playwright", "playwright-core"]) {
      let file: string;
      try {
        file = createRequire(from).resolve(name);
      } catch {
        continue;
      }
      const loaded = (await import(pathToFileURL(file).href)) as Playwright & { default?: Playwright };
      return loaded.chromium ? loaded : loaded.default!;
    }
  }
  throw new SetupError("Playwright was not found in this project. Install it with:\n  npm install -D @playwright/test\n  npx playwright install chromium");
}

/**
 * Start a browser that keeps pages for the Back button, as the browsers of real users do. Playwright turns that off,
 * and its small "headless shell" cannot do it at all. Text that is only in the page would then look lost.
 */
export async function launch(dir: string, name: Config["browser"], headed = false): Promise<Browser> {
  const { chromium } = await findPlaywright(dir);
  try {
    return await chromium.launch({ headless: !headed, channel: name, ignoreDefaultArgs: ["--disable-back-forward-cache"] });
  } catch (error) {
    const { message } = error as Error;
    const isMissing = /Executable doesn't exist|is not found at/.test(message);
    throw new SetupError(isMissing ? `The browser "${name}" is not installed. Run: npx playwright install ${name}${name === "chromium" ? '\nOr use the Chrome that you have, with "browser": "chrome"' : ""}` : `The browser did not start: ${message.split("\n")[0]}`);
  }
}

export async function importDefault(file: string, dir: string, what: string): Promise<unknown> {
  try {
    return ((await import(pathToFileURL(path.resolve(dir, file)).href)) as { default?: unknown }).default;
  } catch (error) {
    const isTypeScript = (error as { code?: string }).code === "ERR_UNKNOWN_FILE_EXTENSION" && /\.[mc]?ts$/.test(file);
    throw new SetupError(isTypeScript ? `Node ${process.versions.node} cannot load ${file}. Use Node 22.18 or newer, or write it in JavaScript (.mjs)` : `Could not load the ${what} ${file}: ${(error as Error).message}`);
  }
}
