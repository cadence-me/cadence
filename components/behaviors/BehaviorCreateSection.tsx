"use client";

import { useCallback, useRef, useState } from "react";

import { BehaviorForm } from "@/components/behaviors/BehaviorForm";
import type { AlongsideFormView } from "@cadence/core/resolvers/alongside.resolver";
import { createLinksMessage, SourceLinkCreateChoice, type SourceLinkChoice } from "@/components/behaviors/SourceLinkSettings";
import { webSourceLinkCoordinator, type SourceLinkCoordinator } from "@/lib/ui/source-links";
import { dispatchBehaviorCreated } from "@/components/behaviors/behavior-events";
import type { ParentOption } from "@/components/behaviors/behavior-list-state";
import type {
  BehaviorActionState,
  BehaviorFormAction,
  CategoryOption,
} from "@/lib/types/behavior";

type BehaviorCreateSectionProps = Readonly<{
  action: BehaviorFormAction;
  categories: CategoryOption[];
  defaultTimezone: string;
  defaultOpen: boolean;
  reminderRuntime?: "web" | "desktop";
  /**
   * Ticket 329: saves the Complete from Hevy choice after the Behavior is created. The web
   * uses its own route by default; a Mac passes one only while linked (Ticket 330).
   */
  sourceLinkCoordinator?: SourceLinkCoordinator | null;
  /** Behaviors of Opportunity: show Available as an opportunity in the form. */
  allowOpportunity?: boolean;
  /**
   * Sub-behaviors (depth 1): Behaviors a new one may go under. When set, the form also
   * lets the person draft sub-behaviors; `action` then receives the `sub_behavior_*`
   * fields (`sub-behavior-form-data.ts`).
   */
  parentOptions?: readonly ParentOption[];
  /** Unique saved places from existing Behaviors for instant local autocomplete. */
  savedPlaces?: readonly string[];
  /** Ticket 358: show the alongside field (unanswered). Passed only while `CADENCE_ALONGSIDE` is on. */
  alongside?: AlongsideFormView;
}>;

export function BehaviorCreateSection({
  action,
  categories,
  defaultTimezone,
  defaultOpen,
  reminderRuntime = "web",
  sourceLinkCoordinator,
  allowOpportunity = true,
  parentOptions,
  savedPlaces,
  alongside,
}: BehaviorCreateSectionProps) {
  const linkCoordinator = sourceLinkCoordinator !== undefined ? sourceLinkCoordinator
    : reminderRuntime === "desktop" ? null : webSourceLinkCoordinator;
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [successMessage, setSuccessMessage] = useState("");
  const [formKey, setFormKey] = useState(0);

  const linkChoices = useRef<readonly SourceLinkChoice[]>([]);
  const handleLinkChoice = useCallback((choices: readonly SourceLinkChoice[]) => { linkChoices.current = choices; }, []);

  const handleSuccess = useCallback((state: BehaviorActionState) => {
    setSuccessMessage(state.message);
    const activeChoices = linkChoices.current.filter((choice) => choice.mode !== "off");

    if (state.behavior) {
      dispatchBehaviorCreated(state.behavior);
      // Tickets 329 and 445: connector links are hosted records saved once the Behavior exists.
      if (activeChoices.length > 0 && linkCoordinator) {
        const behaviorId = state.behavior.id;
        void Promise.all(
          activeChoices.map(async (choice) => {
            try {
              const result = await linkCoordinator.save({
                behaviorId,
                source: choice.source,
                mode: choice.mode,
                selectorKeys: choice.selectorKeys,
              });
              return { source: choice.source, result };
            } catch {
              return { source: choice.source, result: null };
            }
          }),
        ).then((outcomes) => setSuccessMessage(createLinksMessage(outcomes)));
      }
    }

    linkChoices.current = [];
    setIsOpen(false);
    setFormKey((key) => key + 1);
  }, [linkCoordinator]);

  return (
    <section id="create-behavior" className="scroll-mt-20">
      <details
        className="group"
        open={isOpen}
        onToggle={(event) => {
          const nextOpen = event.currentTarget.open;

          setIsOpen(nextOpen);

          if (nextOpen) {
            setSuccessMessage("");
          }
        }}
      >
        <summary className="product-disclosure-trigger flex min-h-12 items-center py-4 text-2xl leading-tight text-foreground">
          <span
            aria-hidden="true"
            className="product-disclosure-indicator"
          />
          <span
            className="product-disclosure-trigger-label"
            style={{
              flex: isOpen ? "1 1 auto" : "0 1 auto",
            }}
          >
            Create behavior
          </span>
        </summary>
        <div className="py-4 pl-4">
          <BehaviorForm
            reminderRuntime={reminderRuntime}
            key={formKey}
            mode="create"
            action={action}
            categories={categories}
            defaultTimezone={defaultTimezone}
            onSuccess={handleSuccess}
            allowOpportunity={allowOpportunity}
            parentOptions={parentOptions}
            allowSubBehaviorDrafts={parentOptions !== undefined}
            savedPlaces={savedPlaces}
            alongside={alongside}
            extraFields={linkCoordinator
              ? <SourceLinkCreateChoice onChange={handleLinkChoice} coordinator={linkCoordinator} />
              : null}
          />
        </div>
      </details>

      {successMessage ? (
        <p
          className="mt-4 text-sm leading-6 text-foreground"
          role="status"
        >
          {successMessage}
        </p>
      ) : null}
    </section>
  );
}
