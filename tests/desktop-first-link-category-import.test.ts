import { expect, it } from "vitest";
import { resolveAccountSync, resolveReviewedAccountSync } from "@cadence/core/resolvers/account-sync.resolver";
import { firstLinkIncludesTravel, preparePrivateFirstLinkImport } from "@cadence/core/services/first-account-link";

it("lets the person import a local Category description into the matching hosted Category", () => {
  const profile = { kind: "profile" as const, id: "profile", value: { timezone: "America/New_York" } };
  const category = (id: string, description: string) => ({
    kind: "category" as const, id,
    value: { id, name: "Medical", description, sort_order: 0, created_at: "2026-11-01T00:00:00Z" },
  });
  const local = { entities: [profile, category("mac", "Local notes")] };
  const hosted = { entities: [profile, category("account", "Hosted notes")] };
  expect(firstLinkIncludesTravel(local)).toBe(true);

  const inputs = { ...preparePrivateFirstLinkImport(local, hosted), hosted, firstLink: true };
  const review = resolveAccountSync(inputs);
  expect(review.conflicts).toMatchObject([{ kind: "category", id: "account" }]);
  const chosen = resolveReviewedAccountSync({
    ...inputs, reviewedFingerprints: review.fingerprints,
    decisions: [{ kind: "category", id: "account", choice: "local" }],
  });
  expect(chosen.hostedWrites).toMatchObject([{ kind: "category", id: "account", value: { description: "Local notes" } }]);
});
