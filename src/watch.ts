import type { Page, Request, Response } from "@playwright/test";
import { isObject } from "./config.js";
import type { Write } from "./types.js";

/** Requests of the tools around the app, such as error reports of the Next.js dev server. */
const DEV_TOOLS = /^\/(__|_next\/|_nuxt\/|@)/;
/** These never end, or say nothing about the form. */
const BACKGROUND = /^(eventsource|websocket|ping|media|image|font|manifest)$/;
/** Headers in which apps send the token of a session. */
export const TOKEN_HEADER = /^(authorization|(x-)?(access|auth|session|user)?-?token)$/i;
const NO_SESSION = /unauth|not (logged|signed) ?in|(log|sign) ?in (again|first)|session|(expired|invalid|missing) (token|jwt)|(token|jwt) (is |has )?(expired|invalid|missing)/i;
const SLOW = 5_000;

export type Watcher = ReturnType<typeof watch>;

/** Follow what a page sends, from now on. */
export function watch(page: Page, isLogin: (url: URL) => boolean) {
  const pending = new Map<Request, number>();
  const answers: Promise<void>[] = [];
  const tokens = new Set<string>();
  let writes: (Write & { request: Request })[] = [];
  let texts: string[] = [];
  let lastChange = Date.now();

  const find = (request: Request | null) => writes.find((one) => one.request === request);
  const started = (request: Request): void => {
    if (BACKGROUND.test(request.resourceType())) return;
    for (const [name, value] of Object.entries(request.headers())) if (TOKEN_HEADER.test(name)) tokens.add(value);
    pending.set(request, Date.now());
    lastChange = Date.now();
    const url = new URL(request.url());
    // An answer can send the request on to the login page, which then answers with 200.
    const from = find(request.redirectedFrom());
    if (from && isLogin(url)) from.refused = true;
    if (isWrite(request)) writes.push({ method: request.method(), url, stopped: false, isPage: request.isNavigationRequest(), refused: false, carriesText: carries(request, texts), request });
  };
  const ended = (request: Request): void => {
    if (pending.delete(request)) lastChange = Date.now();
  };
  const answered = (response: Response): void => {
    const write = find(response.request());
    if (!write) return;
    write.status = response.status();
    if ([401, 403, 419, 440].includes(write.status)) write.refused = true;
  };
  /** GraphQL and some other APIs say no with status 200. */
  const finished = (request: Request): void => {
    const read = async (): Promise<void> => {
      const write = find(request);
      const response = write && (await request.response());
      if (!response || !/\bjson\b/.test(response.headers()["content-type"] ?? "")) return;
      const body: unknown = await response.json();
      const error = isObject(body) && (body.errors ?? body.error ?? (body.ok === false || body.success === false ? body : undefined));
      if (error && NO_SESSION.test(JSON.stringify(error))) write.refused = true;
    };
    answers.push(read().catch(() => {}).finally(() => ended(request)));
  };

  page.on("request", started).on("response", answered).on("requestfinished", finished).on("requestfailed", ended);
  return {
    /** What was sent to change something, since the last `forget`. */
    writes: (): readonly Write[] => writes,
    forget: (): void => void (writes = []),
    /** The app never sent this one. */
    stopped: (request: Request): void => {
      const write = find(request);
      if (write) write.stopped = true;
    },
    /** Tokens that the page has sent so far. */
    tokens: tokens as ReadonlySet<string>,
    /** What was typed, to know which requests carry it. */
    typed: (all: readonly string[]): void => void (texts = [...all]),
    /** Nothing was sent or answered for this long. A request that takes very long does not count, because it may never end. */
    quietFor: (ms: number): boolean => {
      const now = Date.now();
      const busy = [...pending].some(([request, since]) => now - since < SLOW || find(request));
      return !busy && now - lastChange >= ms;
    },
    stop: async (): Promise<void> => {
      page.off("request", started).off("response", answered).off("requestfinished", finished).off("requestfailed", ended);
      await Promise.all(answers);
    },
  };
}

/** Whether a request would change something. GraphQL sends its questions as POST too, and those do not. */
export function isWrite(request: Request): boolean {
  if (/^(GET|HEAD|OPTIONS)$/.test(request.method()) || DEV_TOOLS.test(new URL(request.url()).pathname)) return false;
  let body: unknown;
  try {
    body = JSON.parse(request.postData() ?? "");
  } catch {
    return true;
  }
  const list = Array.isArray(body) ? body : [body];
  const isQuestion = (one: unknown): boolean => isObject(one) && typeof one.query === "string" && /^\s*(#.*\s+)*(query\b|\{|fragment\b)/.test(one.query) && !/(^|\})\s*mutation\b/.test(one.query);
  return !list.length || !list.every(isQuestion);
}

const plain = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

function carries(request: Request, texts: readonly string[]): boolean {
  let body = request.postData() ?? "";
  try {
    body = decodeURIComponent(body.replace(/\+/g, " "));
  } catch {
    // It is not a normal HTML form, so it is not encoded in this way.
  }
  const sent = plain(body);
  return texts.map(plain).some((text) => text.length > 3 && sent.includes(text.slice(0, 40)));
}
