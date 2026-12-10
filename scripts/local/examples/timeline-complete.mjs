// Example --script for `npm run local:see`: mark today's first unresolved Occurrence
// Completed, check the row changed, reload, and check the change was saved.
//
//   npm run local:see -- /timeline --account see --script scripts/local/examples/timeline-complete.mjs
//
// It writes to the account, so it refuses "main" (kept read-mostly for looking). Each run
// completes one more row; when today has none left, start over with:
//   npm run local -- seed --account see --fresh
//
// Row hooks (components/timeline/OccurrenceRow.tsx): article[data-occurrence-id],
// data-visual-tone ("completed" after the click), data-optimistic-status while saving,
// and [data-status-region="label"] for the resolved status text.
export default async function timelineComplete({ page, account, expect, log }) {
  if (!account || account.slug === "main") {
    throw new Error('this example writes data; run it with --account see (or any slug but "main")');
  }
  const today = page.getByRole("region").filter({ hasText: "Current day" }).first();
  await expect(today).toBeVisible();
  const open = today.locator("article[data-occurrence-id]").filter({ has: page.getByRole("button", { name: "Completed", exact: true }) });
  if ((await open.count()) === 0) {
    throw new Error("today has no unresolved Occurrence left to complete; reseed: npm run local -- seed --account see --fresh");
  }
  const row = open.first();
  const id = await row.getAttribute("data-occurrence-id");
  const title = (await row.locator("h3").first().innerText()).trim();
  const toneBefore = await row.getAttribute("data-visual-tone");
  log(`completing ${title} (${id}), tone before: ${toneBefore}`);
  expect(toneBefore).not.toBe("completed");

  await row.hover();
  await row.getByRole("button", { name: "Completed", exact: true }).first().click();

  const same = page.locator(`article[data-occurrence-id="${id}"]`);
  await expect(same).toHaveAttribute("data-visual-tone", "completed", { timeout: 15_000 });
  // The server action has answered once the optimistic marker is gone.
  await expect.poll(() => same.getAttribute("data-optimistic-status"), { timeout: 15_000 }).toBe(null);
  await expect(same.locator('[data-status-region="label"]')).toHaveText("Completed");
  log("row shows Completed; reloading");

  await page.reload({ waitUntil: "domcontentloaded" });
  await same.waitFor({ timeout: 30_000 });
  await expect(same).toHaveAttribute("data-visual-tone", "completed");
  await expect(same.locator('[data-status-region="label"]')).toHaveText("Completed");
  log(`after reload ${title} is still Completed`);
}
