#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { CONFIG_FILE, defaults, parseConfig, type Config } from "./config.js";
import { currentPullRequest, publish } from "./github.js";
import { exitCode, FORMATS, markdown, text, type Format } from "./report.js";
import { check } from "./run.js";
import { SetupError } from "./types.js";

const HELP = `Usage:
  lost-typing [options]             check all forms in ${CONFIG_FILE}
  lost-typing <page...> [options]   check these pages

Fills a form, makes one thing go wrong, goes back like a user would, and looks
whether the text is still there. It presses Save, so use test data only.

  npx lost-typing http://localhost:3000/contact --save "Send"

Options:
  -s, --save <name>        name of the button. Default: Save, or else the only
                           button that sends a form
  -l, --login <file>       a module that signs in: export default async (page) => {}
  -p, --problem <name>     only this problem: save-fails, session-ends, refresh or
                           back. Can be given several times
  -c, --config <file>      default: ${CONFIG_FILE}
      --base-url <url>     use this instead of "baseUrl" in the config file
      --allow-host <host>  also run on this host. Without it, only this computer
                           is allowed. Can be given several times
  -f, --format <name>      text (default), json, or github (summary and comment)
      --headed             show the browser
  -h, --help               show this help
  -v, --version            show the version

Exit codes:
  0  no text was lost
  1  text was lost in a problem that is listed in "failOn"
     (default: save-fails and session-ends)
  2  one of these problems could not be checked`;

function readConfig(file: string | undefined): { config: Config; dir: string } {
  const full = path.resolve(file ?? CONFIG_FILE);
  let given: string;
  try {
    given = readFileSync(full, "utf8");
  } catch (error) {
    if (file === undefined && (error as NodeJS.ErrnoException).code === "ENOENT") return { config: defaults(), dir: process.cwd() };
    throw new SetupError(`Could not read ${file ?? CONFIG_FILE}: ${(error as Error).message}`);
  }
  return { config: parseConfig(given, path.basename(full)), dir: path.dirname(full) };
}

/** Git Bash on Windows turns `/articles/new` into `C:/Program Files/Git/articles/new`. Turn it back. */
const webPath = (given: string): string => (process.env.MSYSTEM ? given.replace(/^[a-z]:\/(?:.*?\/)?(?:git|msys64|msys2)\//i, "/") : given);

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      save: { type: "string", short: "s" },
      login: { type: "string", short: "l" },
      problem: { type: "string", short: "p", multiple: true },
      config: { type: "string", short: "c" },
      "base-url": { type: "string" },
      "allow-host": { type: "string", multiple: true, default: [] },
      format: { type: "string", short: "f", default: "text" },
      headed: { type: "boolean", default: false },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  if (values.help) {
    console.log(HELP);
    return 0;
  }
  if (values.version) {
    const manifest = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    console.log((JSON.parse(manifest) as { version: string }).version);
    return 0;
  }
  const format = values.format as Format;
  if (!FORMATS.includes(format)) throw new SetupError(`Unknown format: ${format}`);
  const { config, dir } = readConfig(values.config);
  if (values["base-url"] !== undefined) config.baseUrl = values["base-url"];
  if (values.login !== undefined) config.login = path.resolve(values.login);
  if (values.problem !== undefined) config.problems = values.problem;
  if (positionals.length) {
    config.forms = positionals.map(webPath).map((page) => ({ ...config.forms.find((form) => form.page === page), page, ...(values.save !== undefined && { save: values.save }) }));
  } else if (values.save !== undefined) throw new SetupError("--save needs the address of a page");

  const pull = format === "github" ? currentPullRequest() : undefined;
  try {
    const report = await check({ config, dir, allowHosts: values["allow-host"], headed: values.headed, onProgress: (message) => console.error(message) });
    console.error();
    console.log(format === "json" ? JSON.stringify(report, null, 2) : text(report));
    const code = exitCode(report);
    if (format === "github") await publish(markdown(report), code !== 0, pull);
    return code;
  } catch (error) {
    // An older comment would now be wrong, so it must say that this check failed.
    if (format === "github" && error instanceof SetupError) {
      await publish("### lost-typing\n\nThe check could not finish, so nothing is known about the forms. The log of this job has the reason.", false, pull);
    }
    throw error;
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    const expected = error instanceof SetupError || String((error as { code?: string }).code).startsWith("ERR_PARSE_ARGS");
    console.error(`lost-typing: ${expected ? (error as Error).message : ((error as Error).stack ?? String(error))}`);
    process.exitCode = 2;
  },
);
