// The same form is open in a second tab, and somebody writes there too. A draft that both tabs share then holds the
// text of the second one, which only shows when the first tab is opened again.
export default {
  name: "two-tabs",
  title: "Two tabs",
  async cause(page, form) {
    const other = await page.context().newPage();
    await other.goto(form.url);
    const fields = other.locator("input:not([type]), input[type=text], textarea").filter({ visible: true });
    await fields.first().waitFor();
    for (const field of await fields.all()) await field.fill("Written in the other tab");
    // An app needs a moment to save a draft.
    await other.waitForTimeout(1_000);
    await other.close();
    await page.reload();
  },
  async happened() {
    return true;
  },
};
