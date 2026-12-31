import type { Browser, BrowserContextOptions } from "@playwright/test";
import { importDefault, launch } from "./browser.js";
import { attempt, type Attempt, type Once } from "./check.js";
import type { Config } from "./config.js";
import { address, protect } from "./guard.js";
import { PROBLEMS } from "./problems/index.js";
import { renew, restoreTab, signIn, type LoginScript, type Session } from "./session.js";
import { OUTCOMES, SetupError, type Editor, type FieldResult, type Form, type FormResult, type Outcome, type Problem, type ProblemResult, type Report } from "./types.js";

export interface Options {
  config: Config;
  /** Files in the config are found from here, and so is Playwright. */
  dir: string;
  /** Hosts other than this computer that may be used. */
  allowHosts?: readonly string[];
  /** Show the browser. */
  headed?: boolean;
  /** Use this browser, and leave it open, instead of starting one. */
  browser?: Browser;
  /** Called before anything is opened, and then once for each form. */
  onProgress?(message: string): void;
}

interface Plugins {
  problems: Problem[];
  editors: Editor[];
}

export async function check({ config, dir, allowHosts = [], headed = false, browser: given, onProgress }: Options): Promise<Report> {
  if (!config.forms.length) throw new SetupError('There is no form to check. Give the address of a page with a form, or list "forms" in the config file');
  const plugins = await loadPlugins(config.plugins, dir);
  const known = [...PROBLEMS, ...plugins.problems];
  const names = [...new Set(known.map(({ name }) => name))];
  for (const [setting, list] of [["problems", config.problems ?? []], ["failOn", config.failOn]] as const) {
    const wrong = list.find((name) => !names.includes(name));
    if (wrong !== undefined) throw new SetupError(`"${setting}": there is no problem "${wrong}". There are: ${names.join(", ")}`);
  }
  const problems = Map.groupBy(known.filter(({ name }) => config.problems?.includes(name) ?? true), ({ name }) => name);
  const named = config.baseUrl === undefined ? undefined : address(config.baseUrl, undefined, allowHosts).href;
  const plans = config.forms.map((form) => ({ form, open: address(form.page, named, allowHosts) }));
  // A login script can use short addresses too, when only the page was given.
  const base = named ?? plans[0]!.open.origin;
  const script = config.login === undefined ? undefined : await importDefault(config.login, dir, "login script");
  if (config.login !== undefined && typeof script !== "function") throw new SetupError(`${config.login} needs a default export: async (page) => { ... }`);

  const hosts = [...new Set(plans.map(({ open }) => open.origin))].join(", ");
  onProgress?.(`lost-typing types into ${plans.length} ${plans.length === 1 ? "form" : "forms"} on ${hosts}, and presses Save. Use test data only.`);
  const browser = given ?? (await launch(dir, config.browser, headed));
  try {
    const checker = new Checker(browser, { config, allowHosts, editors: plugins.editors, base, login: script as LoginScript | undefined });
    const forms: FormResult[] = [];
    for (const [i, { form, open }] of plans.entries()) {
      onProgress?.(`${i + 1} of ${plans.length}: ${form.page}`);
      forms.push(await checker.form(form, open, problems));
    }
    const lost = ({ fields }: FormResult): number => fields.reduce((sum, { characters, results }) => sum + characters * Object.values(results).filter((one) => one === "lost").length, 0);
    return {
      baseUrl: base,
      problems: [...problems].map(([name, ways]) => ({ name, title: ways[0]!.title ?? name })),
      failOn: config.failOn,
      forms: forms.map((one) => [one, lost(one)] as const).sort((a, b) => b[1] - a[1]).map(([one]) => one),
      notes: [],
    };
  } finally {
    if (!given) await browser.close();
  }
}

interface Around {
  config: Config;
  allowHosts: readonly string[];
  editors: Editor[];
  base: string;
  login: LoginScript | undefined;
}

type Tried = Attempt & { way: string | undefined };

class Checker {
  #session: Session | undefined;
  /** Starts somewhere else each time, so that a draft from an earlier check is not taken for a new one. */
  #run = 1_000 + (Math.floor(Date.now() / 1_000) % 9_000);
  readonly #browser: Browser;
  readonly #around: Around;

  constructor(browser: Browser, around: Around) {
    this.#browser = browser;
    this.#around = around;
  }

  /** Every problem starts with a new window and a newly filled form. */
  async form(form: Form, open: URL, problems: Map<string, Problem[]>): Promise<FormResult> {
    const fields = new Map<string, FieldResult>();
    const leftOut = new Map<string, FormResult["leftOut"][number]>();
    const results: ProblemResult[] = [];
    for (const [name, ways] of problems) {
      const title = ways[0]!.title ?? name;
      if (name === "session-ends" && !this.#around.login) {
        results.push({ name, title, status: "not-needed", reason: 'there is no "login" in the config file', details: [] });
        continue;
      }
      const tried: Tried[] = [];
      for (const problem of ways) {
        tried.push({ ...(await this.#attempt(form, open, problem)), way: problem.way });
        // The page itself does not work, so another way would fail too.
        if (tried.at(-1)!.status === "sign-in-needed") break;
      }
      for (const one of tried) for (const left of one.leftOut) leftOut.set(left.field, left);
      results.push({ name, title, ...summary(tried) });
      for (const { fields: seen } of tried) {
        for (const { key, field, kind, characters, outcome } of seen) {
          const known = fields.get(key) ?? { field, kind, characters, results: {} };
          known.characters = Math.max(known.characters, characters);
          known.results[name] = worse(known.results[name], outcome);
          fields.set(key, known);
        }
      }
    }
    return { page: form.page, fields: [...fields.values()], problems: results, leftOut: [...leftOut.values()] };
  }

  async #attempt(form: Form, open: URL, problem: Problem): Promise<Attempt> {
    let result = await this.#once(form, open, problem);
    if (result.status === "sign-in-needed" && this.#around.login && this.#session) {
      // The session can have ended by itself in the meantime.
      this.#session = undefined;
      result = await this.#once(form, open, problem);
    }
    if (result.status === "sign-in-needed" && !this.#around.login) result.reason += '. Give a "login" script in the config file';
    if (result.status === "still-signed-in" && (await this.#isPublic(form, open))) return { ...result, reason: "" };
    if (result.couldGoBack) {
      // Whether Back helps can only be seen before signing in again, so this needs another try.
      const back = await this.#once(form, open, problem, true);
      for (const field of result.fields) {
        if (field.outcome === "lost" && back.fields.find(({ key }) => key === field.key)?.outcome === "after-back") field.outcome = "after-back";
      }
    }
    return result;
  }

  async #once(form: Form, open: URL, problem: Problem, backFromLogin = false): Promise<Attempt> {
    const { config, allowHosts, editors, login } = this.#around;
    if (login) this.#session ??= await signIn(this.#browser, this.#settings(), login, config.login!, allowHosts, config.timeout);
    const session = this.#session;
    const context = await this.#browser.newContext({ ...this.#settings(), ...(session && { storageState: session.state }) });
    try {
      await protect(context, allowHosts);
      if (session) await restoreTab(context, session);
      const once: Once = { form, open, problem, editors, session, login, allowHosts, wait: config.wait, timeout: config.timeout, run: ++this.#run, backFromLogin };
      const result = await attempt(context, once);
      // After a session has ended, only a new one is worth keeping.
      if (session && (problem.name !== "session-ends" || (result.status === "checked" && !backFromLogin))) await renew(session, context);
      return result;
    } finally {
      await context.close();
    }
  }

  /** Whether somebody who never signed in gets the same form. */
  async #isPublic(form: Form, open: URL): Promise<boolean> {
    const context = await this.#browser.newContext(this.#settings());
    try {
      await protect(context, this.#around.allowHosts);
      const { config, editors, allowHosts } = this.#around;
      const nothing: Problem = { name: "nothing", cause: async () => {}, happened: async () => true };
      return (await attempt(context, { form, open, problem: nothing, editors, session: this.#session, login: undefined, allowHosts, wait: 0, timeout: config.timeout, run: ++this.#run, backFromLogin: false })).status === "checked";
    } finally {
      await context.close();
    }
  }

  #settings(): BrowserContextOptions {
    // Requests of a service worker could not be stopped.
    return { baseURL: this.#around.base, serviceWorkers: "block" };
  }
}

const worse = (a: Outcome | undefined, b: Outcome): Outcome => (a !== undefined && OUTCOMES.indexOf(a) > OUTCOMES.indexOf(b) ? a : b);

/** One result for all the ways in which a problem was caused. */
function summary(tried: Tried[]): Pick<ProblemResult, "status" | "reason" | "details"> {
  const inWay = (way: string | undefined, text: string): string => (way === undefined || tried.length === 1 ? text : `with ${way}: ${text}`);
  const details = [...new Set(tried.flatMap((one) => one.details))];
  const failed = tried.filter(({ status }) => status !== "checked");
  if (failed.length) {
    if (failed.every(({ status, reason }) => status === "still-signed-in" && !reason)) return { status: "not-needed", reason: "the form works without signing in", details };
    const isAll = new Set(failed.map(({ reason }) => reason)).size === 1 && failed.length === tried.length;
    return { status: "unchecked", reason: isAll ? failed[0]!.reason : failed.map(({ way, reason }) => inWay(way, reason)).join(". "), details };
  }
  // When only one of the ways loses the text, it helps to know which.
  const lostIn = (one: Tried): string => one.fields.filter(({ outcome }) => outcome === "lost").map(({ field }) => field).join(", ");
  const [first] = tried;
  if (tried.some((one) => lostIn(one) !== lostIn(first!))) details.push(...tried.filter(lostIn).map((one) => inWay(one.way, `${lostIn(one)} lost`)));
  return { status: "checked", reason: "", details };
}

async function loadPlugins(files: readonly string[], dir: string): Promise<Plugins> {
  const plugins: Plugins = { problems: [], editors: [] };
  for (const file of files) {
    for (const one of [await importDefault(file, dir, "plugin")].flat() as (Partial<Problem> & Partial<Editor>)[]) {
      const isNamed = typeof one?.name === "string" && /^[a-z][\w-]*$/i.test(one.name);
      if (isNamed && typeof one.cause === "function" && typeof one.happened === "function") plugins.problems.push(one as Problem);
      else if (isNamed && typeof one.selector === "string" && (one.frame === undefined || (typeof one.frame === "string" && one.frame.trim() !== ""))) plugins.editors.push(one as Editor);
      else throw new SetupError(`${file} is not a plugin. A problem needs a "name", "cause" and "happened", and an editor needs a "name" and a "selector"`);
    }
  }
  return plugins;
}
