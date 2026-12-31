import { SetupError, type Form } from "./types.js";

export const CONFIG_FILE = "lost-typing.config.json";

export const BROWSERS = ["chromium", "chrome", "msedge"] as const;

export interface Config {
  /** Such as `http://localhost:3000`. */
  baseUrl?: string;
  forms: Form[];
  /** A module whose default export signs in: `async (page) => { ... }`. */
  login?: string;
  /** Names of the problems to cause. Default: all. */
  problems?: string[];
  /** Names of the problems in which lost text counts for the exit code. */
  failOn: string[];
  /** Modules with more problems, or with editors. */
  plugins: string[];
  /** How long a page stands before somebody types, and how long the app then gets to save a draft by itself, in milliseconds. */
  wait: number;
  browser: (typeof BROWSERS)[number];
  /** How long to wait for a page or an answer, in milliseconds. */
  timeout: number;
}

export function defaults(): Config {
  // Most apps lose text on Refresh, so that alone should not stop anybody.
  return { forms: [], failOn: ["save-fails", "session-ends"], plugins: [], wait: 2_000, browser: "chromium", timeout: 15_000 };
}

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isFilled = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.every(isFilled);

const TEXT = [isFilled, "a text"] as const;
const TEXTS = [isTexts, "a list of texts"] as const;

type Checks = Record<string, readonly [(value: unknown) => boolean, string]>;
const FORM: Checks = {
  page: TEXT, save: TEXT, confirm: TEXT, ready: TEXT, restore: TEXT,
  values: [(value) => isObject(value) && Object.values(value).every((one) => typeof one === "string"), 'an object such as { "Phone": "+1 555 0100" }'],
};
const SETTINGS: Checks = {
  baseUrl: TEXT, login: TEXT, problems: TEXTS, failOn: TEXTS, plugins: TEXTS,
  forms: [(value) => Array.isArray(value) && value.every(isObject), "a list of forms"],
  wait: [(value) => Number.isInteger(value) && (value as number) >= 0, "a number of milliseconds"],
  browser: [(value) => BROWSERS.includes(value as Config["browser"]), `one of: ${BROWSERS.join(", ")}`],
  timeout: [(value) => Number.isInteger(value) && (value as number) >= 1000, "a number of milliseconds, 1000 or more"],
};

function verify(given: Record<string, unknown>, checks: Checks, where: string): void {
  for (const [key, value] of Object.entries(given)) {
    if (key === "$schema") continue;
    const check = Object.hasOwn(checks, key) ? checks[key] : undefined;
    if (!check) throw new SetupError(`${where}: unknown setting "${key}"`);
    if (!check[0](value)) throw new SetupError(`${where}: "${key}" must be ${check[1]}`);
  }
}

export function parseConfig(text: string, file = CONFIG_FILE): Config {
  let given: unknown;
  try {
    given = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new SetupError(`${file} is not valid JSON: ${(error as Error).message}`);
  }
  if (!isObject(given)) throw new SetupError(`${file}: it must be an object`);
  verify(given, SETTINGS, file);
  const { $schema: _, ...config } = { ...defaults(), ...given } as Config & { $schema?: string };
  config.forms.forEach((form, i) => {
    const where = `${file}: ${form.page ? `form ${form.page}` : `form ${i + 1}`}`;
    verify(form as unknown as Record<string, unknown>, FORM, where);
    if (form.page === undefined) throw new SetupError(`${where} needs a "page"`);
  });
  return config;
}
