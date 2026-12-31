import type { Locator, Page } from "@playwright/test";

/** What became of the text in one field, from good to bad. */
export const OUTCOMES = ["kept", "offered", "after-back", "after-reload", "warned", "lost"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export type Kind = "text" | "long text" | "choice" | "checkbox";

export interface FieldResult {
  /** The label of the field, or its name when it has none. */
  field: string;
  kind: Kind;
  /** How much was typed. A choice or a checkbox counts as 1. */
  characters: number;
  /** One outcome for each problem that could be checked. */
  results: Record<string, Outcome>;
}

export interface ProblemResult {
  name: string;
  title: string;
  /** "not-needed" when the form works without signing in, so no session can end. */
  status: "checked" | "unchecked" | "not-needed";
  /** Why it could not be checked, or was not needed. */
  reason: string;
  /** What helps to understand the result, such as the link that was used to leave. */
  details: string[];
}

export interface FormResult {
  /** Address of the page, as it was given. */
  page: string;
  fields: FieldResult[];
  problems: ProblemResult[];
  /** Fields that nothing was typed into, and why. */
  leftOut: { field: string; reason: string }[];
}

export interface Report {
  baseUrl: string;
  /** The names of all problems, in the order of the table. */
  problems: { name: string; title: string }[];
  /** The problems in which lost text counts for the exit code. */
  failOn: string[];
  /** The form that loses the most comes first. */
  forms: FormResult[];
  notes: string[];
}

export interface Form {
  /** The page with the form, such as `/articles/new`. */
  page: string;
  /** Name of the Save button, or a selector that starts with `css=`. Default: "Save", or else the only button that sends a form. */
  save?: string;
  /** Name of the button that has to be pressed after Save. */
  confirm?: string;
  /** Selector of something that is only there when the form can be used. */
  ready?: string;
  /** What to type, by the label or the name of the field. For fields that only accept certain values. */
  values?: Record<string, string>;
  /** Name of the button or link that brings a draft back, when it is not in English. */
  restore?: string;
}

/** A request that would change something. */
export interface Write {
  method: string;
  url: URL;
  status?: number;
  /** It never reached the server. */
  stopped: boolean;
  /** The browser opens the answer as a page, as with a form without a script. */
  isPage: boolean;
  /** Whether it carries something that was typed. */
  carriesText: boolean;
  /** The server said no: it wants a session, or it moved to the login page. */
  refused: boolean;
}

/** What a problem can do with the form. */
export interface FormHandle {
  /** Address of the page, just before the problem. */
  readonly url: string;
  /** What was sent since the last `save()`. */
  readonly writes: readonly Write[];
  /** Why the last `save()` sent nothing, such as a field that the form does not accept. */
  readonly trouble: string | undefined;
  /** Press Save, and wait until everything that it started is done. */
  save(): Promise<void>;
  /** Whether the app asks to sign in now. */
  onLoginPage(): Promise<boolean>;
  /** Use it in `prepare`. From the first typed letter on, requests that save something do not reach the server. */
  stopSaves(how: "error 500" | "no connection"): Promise<void>;
  /** Remove the cookies and tokens that came from signing in. */
  endSession(): Promise<void>;
  /** Go to another page of the app, as somebody does who clicks the wrong link. */
  leave(): Promise<void>;
  /** Press Back in the browser. */
  back(): Promise<void>;
}

/** Something that makes people lose what they typed. */
export interface Problem {
  /** Such as `save-fails`. Used in the config file and in the JSON output. */
  name: string;
  /** For the table. Default: the name. */
  title?: string;
  /** Problems with the same name share a column. This tells them apart, such as "no connection". */
  way?: string;
  /** Called before the page is opened. */
  prepare?(page: Page, form: FormHandle): Promise<void>;
  /** Called when the form is filled. */
  cause(page: Page, form: FormHandle): Promise<void>;
  /** False, or the reason, when the problem did not really happen. */
  happened(page: Page, form: FormHandle): Promise<boolean | string>;
}

/** A rich text editor, which is not a normal field. */
export interface Editor {
  name: string;
  /** Finds the part that people type in, such as `.ProseMirror`. */
  selector: string;
  /** Optional CSS selector for the iframe containing the editable element. */
  frame?: string;
  /** Default: Playwright's `fill`. */
  fill?(editor: Locator, text: string): Promise<void>;
  /** Default: the text that can be seen. */
  read?(editor: Locator): Promise<string>;
}

/** A problem the user can fix. Shown without a stack trace. */
export class SetupError extends Error {}

/** Nothing is known about the form. The message says why. */
export class Unchecked extends Error {}

/** The page asks to sign in, although nothing has happened yet. */
export class SignInNeeded extends Unchecked {}

/** Save was accepted without a session. */
export class StillSignedIn extends Unchecked {}
