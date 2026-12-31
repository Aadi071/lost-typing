import type { FieldResult, FormResult, Outcome, ProblemResult, Report } from "./types.js";

export const FORMATS = ["text", "json", "github"] as const;
export type Format = (typeof FORMATS)[number];

/** Only lost text is loud, so that it can be found in a long table. */
const WORDS: Record<Outcome, string> = { kept: "kept", offered: "offered", "after-back": "after Back", "after-reload": "after Reload", warned: "warned", lost: "LOST" };
const LEGEND: Partial<Record<Outcome, string>> = {
  offered: "not in the field, but the page shows the text or offers to bring it back",
  "after-back": "the text is only there after pressing Back",
  "after-reload": "the browser shows an error page, and only reloading that sends the text again. Back leads past the form",
  warned: "the text is gone, but there was a question before leaving",
};

const count = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
/** Make characters visible that cannot be seen, or that change how the text around them is shown. */
const visible = (text: string): string => text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, (char) => (/\s/.test(char) ? " " : `\\u{${char.codePointAt(0)!.toString(16)}}`));

const lostIn = ({ results }: FieldResult): string[] => Object.keys(results).filter((name) => results[name] === "lost");
const losing = ({ forms }: Report): FormResult[] => forms.filter(({ fields }) => fields.some((field) => lostIn(field).length));
const uncheckedIn = ({ problems }: FormResult): ProblemResult[] => problems.filter(({ status }) => status === "unchecked");

/** Only the problems in `failOn` count. Lost text counts more than something that could not be checked, because it is certain. */
export function exitCode({ forms, failOn }: Report): 0 | 1 | 2 {
  if (forms.some(({ fields }) => fields.some((field) => lostIn(field).some((name) => failOn.includes(name))))) return 1;
  return forms.some((form) => uncheckedIn(form).some(({ name }) => failOn.includes(name))) ? 2 : 0;
}

/** What one cell of the table says. */
function cell(form: FormResult, name: string, field?: FieldResult): string {
  const { status } = form.problems.find((one) => one.name === name)!;
  // One way of causing the problem can work and another not. What was seen is still true.
  const outcome = (field ?? form.fields[0])?.results[name];
  if (outcome !== undefined) return WORDS[outcome];
  return status === "unchecked" ? "?" : "–";
}

/** The same for every field, so one line is enough. */
const isEven = ({ fields }: FormResult): boolean => fields.length < 2 || fields.every(({ results }) => JSON.stringify(Object.entries(results).sort()) === JSON.stringify(Object.entries(fields[0]!.results).sort()));

function worst(report: Report): string {
  const all = losing(report).flatMap(({ page, fields }) => fields.filter((field) => lostIn(field).length).map((field) => ({ page, field })));
  const { page, field } = all.sort((a, b) => b.field.characters - a.field.characters || lostIn(b.field).length - lostIn(a.field).length)[0]!;
  return `Worst: ${page}, ${JSON.stringify(field.field)} (${field.kind})`;
}

export function headline(report: Report): string {
  const [lost, open] = [losing(report).length, report.forms.filter((form) => uncheckedIn(form).length).length];
  const parts = [
    lost ? `${count(lost, "form")} ${lost === 1 ? "loses" : "lose"} text. ${visible(worst(report))}` : "",
    open ? `${count(open, "form")} could not be checked completely` : "",
  ].filter(Boolean);
  if (parts.length) return parts.join(". ");
  const isAsked = report.forms.some(({ fields }) => fields.some(({ results }) => Object.values(results).includes("warned")));
  return `No text was lost${isAsked ? " without a question first" : ""} in ${count(report.forms.length, "form")}`;
}

/** Why a red table can still end with exit code 0. */
function aboutExitCode(report: Report): string | undefined {
  const other = report.problems.filter(({ name }) => !report.failOn.includes(name) && losing(report).some(({ fields }) => fields.some((field) => lostIn(field).includes(name))));
  if (!other.length) return undefined;
  const names = other.map(({ title }) => title).join(" and ");
  return `${names} ${other.length === 1 ? "does" : "do"} not count for the exit code. "failOn" in the config file changes that.`;
}

const usedWords = (report: Report): string[] => {
  const used = new Set(report.forms.flatMap(({ fields }) => fields.flatMap(({ results }) => Object.values(results))));
  return Object.entries(LEGEND).filter(([outcome]) => used.has(outcome as Outcome)).map(([outcome, meaning]) => `${WORDS[outcome as Outcome]}: ${meaning}`);
};

const remarks = (form: FormResult): string[] => [
  ...form.problems.flatMap(({ title, status, reason, details }) => [...(status === "unchecked" ? [`${title}: could not check: ${reason}`] : []), ...details.filter(() => status !== "not-needed").map((detail) => `${title}: ${detail}`)]),
  ...form.leftOut.map(({ field, reason }) => `not checked: ${field}, because ${reason}`),
];

export function text(report: Report): string {
  const { problems, forms } = report;
  const label = (field: FieldResult): string => `  ${visible(field.field)}`;
  const names = forms.flatMap((form) => [visible(form.page), ...(isEven(form) ? [] : form.fields.map(label))]);
  const first = Math.max(0, ...names.map((name) => name.length)) + 3;
  const widths = problems.map(({ name, title }) => Math.max(title.length, 10, ...forms.flatMap((form) => [undefined, ...form.fields].map((field) => cell(form, name, field).length))) + 3);
  const row = (name: string, cells: string[]): string => `${name.padEnd(first)}${cells.map((one, i) => one.padEnd(widths[i]!)).join("")}`.trimEnd();
  const titles = problems.map(({ title }) => title);
  const lines: string[] = [];
  forms.forEach((form, i) => {
    const page = visible(form.page);
    if (isEven(form)) {
      if (i === 0) lines.push(row("", titles));
      lines.push(row(page, problems.map(({ name }) => cell(form, name))));
    } else {
      lines.push(i === 0 ? row(page, titles) : page);
      for (const field of form.fields) lines.push(row(label(field), problems.map(({ name }) => cell(form, name, field))));
    }
    lines.push(...remarks(form).map((one) => `    ${visible(one)}`), "");
  });
  const words = usedWords(report);
  if (words.length) lines.push(...words, "");
  lines.push(`${headline(report)}.`);
  const about = aboutExitCode(report);
  if (about) lines.push(about);
  return lines.join("\n");
}

/** Text from the app goes into code marks, so it cannot add links, mentions or markup to a comment. */
function code(value: string): string {
  const flat = visible(value).replaceAll("|", "\\|") || " ";
  const longest = Math.max(0, ...[...flat.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  // Markdown takes one space away at each end, but only when both ends have one.
  const space = longest || /^ .* $/.test(flat) ? " " : "";
  return `${fence}${space}${flat}${space}${fence}`;
}

/** A comment for the pull request. `limit` keeps it below the size that GitHub accepts. */
export function markdown(report: Report, limit = 60_000): string {
  const { problems, forms } = report;
  const loud = (word: string): string => (word === WORDS.lost ? `**${word}**` : word);
  const lost = losing(report);
  const summary = lost.length ? `${count(lost.length, "form")} ${lost.length === 1 ? "loses" : "lose"} text.` : `${headline(report)}.`;
  const top = ["### lost-typing", "", summary, ""];
  const table = [`| | ${problems.map(({ title }) => title).join(" | ")} |`, `|---|${problems.map(() => "---").join("|")}|`];
  const notes: string[] = [];
  for (const form of forms) {
    const row = (name: string, field?: FieldResult): string => `| ${name} | ${problems.map(({ name }) => loud(cell(form, name, field))).join(" | ")} |`;
    if (isEven(form)) table.push(row(code(form.page)));
    else table.push(...form.fields.map((field) => row(`${code(form.page)} ${code(field.field)}`, field)));
    notes.push(...remarks(form).map((one) => `- ${code(form.page)} ${code(one)}`));
  }
  const about = aboutExitCode(report);
  const lines = [...top, ...table, "", ...usedWords(report).map((one) => `- ${one}`), ...notes, "", ...(about ? [about, ""] : []), "<sub>Every form was filled, one thing went wrong, and then the text was looked for in the way a user would.</sub>"];
  const full = lines.join("\n");
  return full.length <= limit ? full : [...top, "The full table is too long for a comment. It is in the log of this job."].join("\n");
}
