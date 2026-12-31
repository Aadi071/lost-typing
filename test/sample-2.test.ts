import { test } from "vitest";
import { checkPage, names } from "./sample.js";

test.for(names.filter((_, i) => i % 2 === 1))("sample app: %s", checkPage);
