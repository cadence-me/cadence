import { renderToStaticMarkup } from "react-dom/server";

import { describe, expect, it } from "vitest";

import { PromptLibraryPanel } from "../components/export/PromptLibraryPanel";

describe("Prompt library UI", () => {
  it("renders unboxed disclosure rows with prompt details and copy status", () => {
    const html = renderToStaticMarkup(<PromptLibraryPanel />);

    for (const text of [
      "Cluster the reasons in occurrence notes for Not Completed occurrences into ranked themes.",
      "Needs any export format with the Include occurrence notes option selected; note values are blank otherwise.",
      "Cluster the notes into recurring reason themes, name each theme plainly", "Copy prompt", 'aria-label="Copy prompt: Notes-explained failures"',
      'aria-live="polite"', "<details", "<summary",
    ]) expect(html).toContain(text);

    const listClass = html.match(/<ul class="([^"]*)"/)?.[1];
    expect(listClass).toContain("divide-y divide-line");
    expect(listClass?.split(" ")).not.toContain("border");
  });
});
