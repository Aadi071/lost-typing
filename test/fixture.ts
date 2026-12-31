import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser } from "@playwright/test";
import { launch } from "../src/browser.js";
import { parseConfig, type Config } from "../src/config.js";
import { exitCode } from "../src/report.js";
import { check } from "../src/run.js";
import { SetupError, type Form, type FormResult, type Report } from "../src/types.js";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
const servers: Server[] = [];
let browser: Promise<Browser> | undefined;
export async function cleanUp(): Promise<void> {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
  await (await browser)?.close();
}

export function folder(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(path.join(tmpdir(), "lost-typing-test-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

export interface Asked {
  method: string;
  path: string;
  body: any;
  headers: IncomingMessage["headers"];
}
export type Answer = { status?: number; html?: string; json?: unknown; headers?: Record<string, string> };

/** A server that answers with what the function returns. */
export async function serve(answer: (asked: Asked) => Answer | undefined) {
  const asked: Asked[] = [];
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const part of request) text += part;
    const body: unknown = /json/.test(request.headers["content-type"] ?? "") && text ? JSON.parse(text) : text;
    const one = { method: request.method!, path: request.url!, body, headers: request.headers };
    if (one.path !== "/favicon.ico") asked.push(one);
    const { status = 200, html, json = {}, headers = {} } = answer(one) ?? { status: 404 };
    response.writeHead(status, { "content-type": html === undefined ? "application/json" : "text/html; charset=utf-8", ...headers }).end(html ?? JSON.stringify(json));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://localhost:${(server.address() as AddressInfo).port}`, asked, writes: () => asked.filter(({ method }) => method !== "GET") };
}

/** A form that is sent with fetch. It stays as it is when saving fails, unless `failed` or `signedOut` do something else. */
export const page = ({ fields = '<label>Title <input name="title"></label>', button = "<button>Save</button>", script = "", headers = "{}", failed = "", refused = "", signedOut = 'location.href = "/login"', submit = "send()" } = {}): string => `<!doctype html>
<nav><a href="/other">Other page</a></nav><form>${fields}${button}</form>
<script>
  const form = document.querySelector("form");
  const values = () => Object.fromEntries(new FormData(form));
  const send = async () => {
    let answer;
    try { answer = await fetch("/api/save", { method: "POST", headers: { "content-type": "application/json", ...${headers} }, body: JSON.stringify(values()) }); } catch { ${failed}; return; }
    if (answer.status === 401) { ${signedOut}; return; }
    if (!answer.ok) { ${refused} }
  };
  form.addEventListener("submit", (event) => { event.preventDefault(); ${submit}; });
  ${script}
</script>`;

/** Keeps every letter in this browser, and puts it back when the page opens. */
export const DRAFT = `
  form.title.value = localStorage.getItem("draft") ?? "";
  form.addEventListener("input", () => localStorage.setItem("draft", form.title.value));`;

export const LOGIN_PAGE = '<!doctype html><form method="post"><label>Password <input type="password" name="password"></label><button>Sign in</button></form>';
export const LOGIN_SCRIPT = `export default async (page) => {
  await page.goto("/login");
  await page.getByLabel("Password").fill("secret");
  await page.getByRole("button", { name: "Sign in" }).click();
};`;

/** An app with one form on `/edit`. `more` can answer first. */
export function app(html: string, more: (asked: Asked) => Answer | undefined = () => undefined) {
  return serve((asked) => more(asked) ?? (asked.path === "/edit" ? { html } : asked.path === "/other" || asked.path === "/" ? { html: "<h1>Another page</h1>" } : asked.path === "/api/save" ? { json: {} } : undefined));
}

/** The same, for people who are signed in. `after` is where the login page sends them. */
export function closedApp(html: string, { after = "/edit", cookie = "session", more = (_: Asked): Answer | undefined => undefined } = {}) {
  return app(html, (asked) => {
    const other = more(asked);
    if (other) return other;
    if (asked.path === "/login") return asked.method === "GET" ? { html: LOGIN_PAGE } : { status: 303, headers: { location: after, "set-cookie": `${cookie}=yes; Path=/` } };
    if (asked.headers.cookie?.includes(`${cookie}=yes`)) return undefined;
    return asked.path === "/api/save" ? { status: 401 } : asked.path === "/edit" ? { status: 303, headers: { location: "/login" } } : undefined;
  });
}

export function cli(args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    // The variables of a real job must not get into the tests.
    const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(GITHUB_|MSYSTEM)/.test(name)));
    const child = spawn(process.execPath, [path.join(ROOT, "dist/cli.js"), ...args], { cwd, env: { ...clean, ...env } });
    let [stdout, stderr] = ["", ""];
    child.stdout.on("data", (data) => (stdout += data));
    child.stderr.on("data", (data) => (stderr += data));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

interface Run {
  form?: Partial<Form>;
  config?: Partial<Config>;
  files?: Record<string, string>;
  /** Hosts other than this computer. */
  allowHosts?: string[];
}

/** Check `/edit`. All tests of a file share a browser, because starting one takes a while. */
export async function run(url: string, { form = {}, config = {}, files = {}, allowHosts = [] }: Run = {}) {
  const settings = JSON.stringify({ baseUrl: url, wait: 300, timeout: 10_000, forms: [{ page: "/edit", ...form }], ...config });
  const dir = folder({ "login.mjs": LOGIN_SCRIPT, ...files });
  let [report, error] = [undefined as Report | undefined, ""];
  try {
    report = await check({ config: parseConfig(settings), dir, allowHosts, browser: await (browser ??= launch(ROOT, "chromium")) });
  } catch (problem) {
    if (!(problem instanceof SetupError)) throw problem;
    error = problem.message;
  }
  const result = report?.forms[0] as FormResult;
  return { report, error, code: report ? exitCode(report) : 2, form: result, problem: (name: string) => result.problems.find((one) => one.name === name)!, results: Object.fromEntries((result?.fields ?? []).map(({ field, results }) => [field, results])) };
}
