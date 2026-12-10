import { afterEach, describe, expect, it } from "vitest";

import { createBehaviorLogImportBundleFingerprint, resolveBehaviorLogImportPreview } from "@cadence/core/resolvers/behaviorlog-import.resolver";
import { resolveBehaviorLogRestorePreview } from "@cadence/core/resolvers/behaviorlog-restore.resolver";
import { sortSubBehaviors } from "@cadence/core/resolvers/sub-behavior.resolver";
import { briefingBehaviorNames } from "@cadence/core/services/daily-brief-presentation";
import { collectSavedBehaviorPlaces } from "@cadence/core/services/place-search";
import { compareCodePoints, compareDisplayText, comparePinnedEnglishOrder, foldCase } from "../packages/core/src/text-order";
import type { BehaviorLogExistingBehavior } from "@cadence/core/types/behaviorlog-import";
import { DEFAULT_TIMEZONE } from "@cadence/core/types/recurrence";
import { behavior, bundleFiles, occurrence, slot } from "./helpers/export-input-fixture";

/**
 * Ticket 401: core's sorted and fingerprinted outputs must not depend on the host's default locale.
 *
 * Vitest runs every test in one Node process, so `LANG` cannot change between cases. Instead the
 * host default is swapped in process: every locale-sensitive entry point that falls back to the
 * default when no locale is passed (`localeCompare`, `toLocaleLowerCase`, `toLocaleUpperCase`,
 * `Intl.Collator`) is wrapped to use the simulated host locale. Core code that still read the
 * default (as all of these call sites did before Ticket 401) gives a different answer under
 * Lithuanian ("y" sorts with "i"), Danish ("aa" sorts as "å", after "z"), Turkish ("I" lowercases
 * to dotless "ı") or Japanese, and the comparison with en-US below fails.
 */
const HOST_LOCALES = ["lt", "tr", "da", "ja-JP"] as const;

const original = {
  localeCompare: String.prototype.localeCompare,
  toLocaleLowerCase: String.prototype.toLocaleLowerCase,
  toLocaleUpperCase: String.prototype.toLocaleUpperCase,
  Collator: Intl.Collator,
};

function simulateHostLocale(locale: string) {
  String.prototype.localeCompare = function (this: string, that: string, locales?: Intl.LocalesArgument, options?: Intl.CollatorOptions) {
    return original.localeCompare.call(this, that, locales ?? locale, options);
  };
  String.prototype.toLocaleLowerCase = function (this: string, locales?: Intl.LocalesArgument) {
    return original.toLocaleLowerCase.call(this, locales ?? locale);
  };
  String.prototype.toLocaleUpperCase = function (this: string, locales?: Intl.LocalesArgument) {
    return original.toLocaleUpperCase.call(this, locales ?? locale);
  };
  Intl.Collator = new Proxy(original.Collator, {
    construct: (target, [locales, options]) => new target(locales ?? locale, options),
    apply: (target, _this, [locales, options]) => target(locales ?? locale, options),
  });
}

function restoreHostLocale() {
  String.prototype.localeCompare = original.localeCompare;
  String.prototype.toLocaleLowerCase = original.toLocaleLowerCase;
  String.prototype.toLocaleUpperCase = original.toLocaleUpperCase;
  Intl.Collator = original.Collator;
}

afterEach(restoreHostLocale);

// Titles and names chosen so Lithuanian, Danish, Turkish and Japanese collation or case folding disagree with English.
// Japanese orders kanji by reading ("愛" before "和"); the root order English uses does not.
const TITLES = ["Yoga", "Juggle", "Aarhus run", "Zumba", "Ice bath", "ichi stretch", "Øresund walk", "Bike", "和 tea", "愛 walk"];
const CATEGORIES = [
  { id: "category-yard", name: "Yard", sortOrder: 1 },
  { id: "category-jog", name: "Jogging", sortOrder: 1 },
  { id: "category-aa", name: "Aalborg", sortOrder: 1 },
  { id: "category-i", name: "Indoor", sortOrder: 1 },
];

function exportedFiles() {
  const behaviors = TITLES.map((title, index) => {
    const category = CATEGORIES[index % CATEGORIES.length]!;
    return behavior({
      id: `behavior-${index}`, title, categoryId: category.id, categoryName: category.name,
      scheduleSlots: [slot({ id: `slot-${index}`, startTime: `${String(6 + index).padStart(2, "0")}:00` })],
    });
  });
  const occurrences = TITLES.map((_title, index) => occurrence({
    id: `occurrence-${index}`, behaviorId: `behavior-${index}`, behaviorScheduleSlotId: `slot-${index}`,
    note: `Note ${TITLES[(index + 3) % TITLES.length]}`,
  }));
  return bundleFiles({ behaviors, occurrences, categories: CATEGORIES, statusEvents: [] });
}

/** Every sorted or fingerprinted output this test pins, as one comparable value. */
function determinismSnapshot() {
  const files = exportedFiles();
  const importPreview = resolveBehaviorLogImportPreview({ files });
  const restore = resolveBehaviorLogRestorePreview({
    importPreview,
    existing: {
      behaviors: [
        // Same Behavior as the bundle's "ichi stretch" except for case: a match only under a
        // locale-independent case fold (Turkish lowercases "I" to dotless "ı").
        { id: "behavior-5", title: "ICHI STRETCH", description: "Night brushing", category: "Jogging", active: true, archivedAt: null,
          configurationSnapshot: { timezone: DEFAULT_TIMEZONE } as BehaviorLogExistingBehavior["configurationSnapshot"] },
        { id: "local-yoga", title: "YOGA", category: "other", active: true, archivedAt: null },
      ],
    },
  });
  return {
    exportFiles: files.map((file) => ({ path: file.path, content: file.content })),
    bundleFingerprint: createBehaviorLogImportBundleFingerprint([
      ...files,
      { path: "Notes/Zeta.md", content: "z" },
      { path: "notes/alpha_1.md", content: "a" },
    ]),
    restore: {
      bundleFingerprint: restore.bundleFingerprint,
      localDataFingerprint: restore.localDataFingerprint,
      previewFingerprint: restore.previewFingerprint,
      actions: restore.actions,
    },
    subBehaviorOrder: sortSubBehaviors(TITLES.map((title, index) => ({ id: `sub-${index}`, title, subBehaviorSortOrder: 0 })))
      .map((step) => step.title),
    places: collectSavedBehaviorPlaces(TITLES.map((title) => ({ whereKind: "place", locationText: `${title} park` }))),
    briefingNames: briefingBehaviorNames(TITLES, [TITLES.join(" and ")]),
    folded: ["ICE BATH", "Iİıi"].map(foldCase),
    display: [...TITLES].sort(compareDisplayText),
    pinned: ["manifest.json", "README.md", "scheduleExternalId", "scheduledForUtc"].sort(comparePinnedEnglishOrder),
    codePoints: ["b", "B", "a_1", "a1", "\u{1F600}", "�", "é", "z"].sort(compareCodePoints),
  };
}

describe("core output does not depend on the host locale", () => {
  it("the simulated host locale really changes the bare forms", () => {
    simulateHostLocale("lt");
    expect(["Yoga", "Juggle"].sort((a, b) => a.localeCompare(b))).toEqual(["Yoga", "Juggle"]);
    simulateHostLocale("da");
    expect(["Aarhus", "Bike"].sort((a, b) => a.localeCompare(b))).toEqual(["Bike", "Aarhus"]);
    simulateHostLocale("ja-JP");
    expect(["和", "愛"].sort((a, b) => a.localeCompare(b))).toEqual(["愛", "和"]);
    simulateHostLocale("tr");
    expect("ICE".toLocaleLowerCase()).toBe("ıce");
    expect(new Intl.Collator().resolvedOptions().locale).toBe("tr");
  });

  const english = (() => {
    simulateHostLocale("en-US");
    try {
      return determinismSnapshot();
    } finally {
      restoreHostLocale();
    }
  })();

  it("pins the English results", () => {
    expect(english.display).toEqual(["Aarhus run", "Bike", "Ice bath", "ichi stretch", "Juggle", "Øresund walk", "Yoga", "Zumba", "和 tea", "愛 walk"]);
    expect(english.subBehaviorOrder).toEqual(english.display);
    expect(english.pinned).toEqual(["manifest.json", "README.md", "scheduledForUtc", "scheduleExternalId"]);
    expect(english.folded).toEqual(["ice bath", "ii̇ıi"]);
    expect(english.codePoints).toEqual(["B", "a1", "a_1", "b", "z", "é", "�", "\u{1F600}"]);
    expect(english.exportFiles.map((file) => file.path)).toContain("README.md");
    expect(english.restore.actions.behaviors.find((action) => action.localId === "behavior-5")?.action).toBe("keep");
  });

  for (const locale of HOST_LOCALES) {
    it(`gives the en-US result under ${locale}`, () => {
      simulateHostLocale(locale);
      expect(determinismSnapshot()).toEqual(english);
    });
  }
});
