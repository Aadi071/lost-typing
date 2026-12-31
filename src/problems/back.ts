import type { Problem } from "../types.js";

/** Somebody clicks the wrong link, and presses Back. */
export const back: Problem = {
  name: "back",
  title: "Back",
  async cause(page, form) {
    await form.leave();
    // The app can ask first. Then nobody has left yet.
    if (page.url() !== form.url) await form.back();
  },
  happened: async (page, form) => new URL(page.url()).pathname === new URL(form.url).pathname || `pressing Back led to ${new URL(page.url()).pathname}, and not to the form`,
};
