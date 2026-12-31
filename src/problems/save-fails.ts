import type { Problem } from "../types.js";

const failing = (way: "error 500" | "no connection"): Problem => ({
  name: "save-fails",
  title: "Save fails",
  way,
  prepare: (_, form) => form.stopSaves(way),
  cause: (_, form) => form.save(),
  happened: async (_, form) => form.trouble ?? true,
});

/** The server answers with an error, and then it cannot be reached at all. */
export const saveFails: Problem[] = [failing("error 500"), failing("no connection")];
