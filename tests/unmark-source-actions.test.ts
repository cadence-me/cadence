// Ticket 447: each web action names the one control that can send its status back to
// Unresolved, so the status event records which control a person used.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ markOccurrenceStatusFromFormData: vi.fn() }));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/services/occurrence.service", () => ({
  markOccurrenceStatusFromFormData: mocks.markOccurrenceStatusFromFormData,
  markParentSlotStatusFromFormData: vi.fn(),
  occurrenceErrorToActionState: vi.fn(() => ({ status: "error", message: "Action failed." })),
  updateOccurrenceNoteFromFormData: vi.fn(),
}));

const IDLE = { status: "idle", message: "" } as const;

function unmarkForm(): FormData {
  const formData = new FormData();
  formData.set("occurrence_id", "11111111-1111-4111-8111-111111111111");
  formData.set("expected_status", "completed");
  formData.set("status", "unresolved");
  return formData;
}

describe("unmark source by web action (Ticket 447)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.markOccurrenceStatusFromFormData.mockResolvedValue(undefined);
  });

  it("names the Timeline row for the Timeline's status action", async () => {
    const { markOccurrenceStatusAction } = await import("../app/(app)/timeline/actions");
    const formData = unmarkForm();
    await expect(markOccurrenceStatusAction(IDLE, formData)).resolves.toMatchObject({ status: "success", nextStatus: "unresolved" });
    expect(mocks.markOccurrenceStatusFromFormData).toHaveBeenCalledExactlyOnceWith(formData, { unmarkSource: "timeline_row" });
  });

  it("names the Behavior review list for its status action", async () => {
    const { markBehaviorReviewOccurrenceStatusAction } = await import("../app/(app)/behaviors/actions");
    const formData = unmarkForm();
    await expect(markBehaviorReviewOccurrenceStatusAction(IDLE, formData)).resolves.toMatchObject({ status: "success", nextStatus: "unresolved" });
    expect(mocks.markOccurrenceStatusFromFormData).toHaveBeenCalledExactlyOnceWith(formData, { unmarkSource: "behavior_review" });
  });
});
