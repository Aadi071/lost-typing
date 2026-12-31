import type { Problem } from "../types.js";

export const refresh: Problem = {
  name: "refresh",
  title: "Refresh",
  cause: async (page) => void (await page.reload({ waitUntil: "domcontentloaded" })),
  happened: async () => true,
};
