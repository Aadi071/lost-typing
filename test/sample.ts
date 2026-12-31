import { readFileSync } from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import type { Config } from "../src/config.js";
import type { Report } from "../src/types.js";
import { cli, folder, ROOT } from "./fixture.js";

const { start } = (await import("../sample-app/server.mjs" as string)) as { start(): Promise<{ url: string; saved: { path: string; body: string }[]; close(): void }> };
const config = JSON.parse(readFileSync(path.join(ROOT, "sample-app/lost-typing.config.json"), "utf8")) as Config;

/** What each form of the sample app does: save fails, session ends, refresh, back. */
const EXPECTED: Record<string, { fields: Record<string, string>; code: number }> = {
  "/articles/new": { fields: { Title: "kept kept kept kept", Body: "kept after-back lost kept" }, code: 0 },
  "/contact": { fields: { "Your name": "after-reload - lost kept", Message: "after-reload - lost kept" }, code: 0 },
  "/tickets/new": { fields: { Subject: "lost after-back lost kept", "What happened?": "lost after-back lost kept" }, code: 1 },
  "/notes/new": { fields: { Title: "kept kept kept kept", Note: "kept kept kept kept" }, code: 0 },
  "/letters/new": { fields: { To: "kept offered offered kept", Letter: "kept offered offered kept" }, code: 0 },
  "/reviews/new": { fields: { Product: "kept after-back warned kept", Review: "kept after-back warned kept" }, code: 0 },
  "/polls/new": { fields: { Question: "kept ? lost kept" }, code: 2 },
  "/profile": { fields: Object.fromEntries(["Name", "Email", "Birthday", "Team size", "Country", "Contact me by", "Send me news", "About me"].map((name) => [name, "kept after-back lost kept"])), code: 0 },
};
export const names = Object.keys(EXPECTED);
export const inConfig = config.forms.map(({ page }) => page);

/** Run the real command on one page of a new sample app. */
export async function checkPage(page: string): Promise<void> {
  const app = await start();
  const dir = folder({ "lost-typing.config.json": JSON.stringify({ ...config, wait: 500, baseUrl: app.url, forms: config.forms.filter((form) => form.page === page) }), "login.mjs": readFileSync(path.join(ROOT, "sample-app/login.mjs"), "utf8") });
  const { stdout, stderr, code } = await cli(["--format", "json"], dir);
  app.close();
  expect(stderr).toContain(`lost-typing types into 1 form on ${app.url}, and presses Save. Use test data only.`);
  const { forms: [form], problems } = JSON.parse(stdout) as Report;
  const word = (name: string, outcome: string | undefined): string => outcome ?? (form!.problems.find((one) => one.name === name)!.status === "unchecked" ? "?" : "-");
  expect(Object.fromEntries(form!.fields.map(({ field, results }) => [field, problems.map(({ name }) => word(name, results[name])).join(" ")]))).toEqual(EXPECTED[page]!.fields);
  expect(code).toBe(EXPECTED[page]!.code);
  // Only "Session ends" lets a request through, and only these two are accepted without a session.
  expect(app.saved.map((one) => one.path)).toEqual(page === "/polls/new" ? ["/api/open"] : page === "/contact" ? ["/contact"] : []);
}
