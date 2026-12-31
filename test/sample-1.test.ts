import { expect, test } from "vitest";
import { checkPage, inConfig, names } from "./sample.js";

test("every form of the sample app is checked", () => {
  expect(inConfig).toEqual(names);
});

// The other half is in sample-2.test.ts, so that both can run at the same time.
test.for(names.filter((_, i) => i % 2 === 0))("sample app: %s", checkPage);
