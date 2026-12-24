// jsdom ships no types and the repository adds no @types package for it. This declares
// the small part the view harness uses (tests/helpers/view-harness.ts).
declare module "jsdom" {
  export class JSDOM {
    constructor(html?: string, options?: Record<string, unknown>);
    readonly window: Window & typeof globalThis;
    getInternalVMContext(): import("node:vm").Context;
  }
}
