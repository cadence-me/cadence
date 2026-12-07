export interface VerifyStep {
  name: string;
  command: string[];
  slow?: boolean;
  code?: boolean;
  fastOnly?: boolean;
  skip: string | null;
}
export function touches(changed: string[] | null, prefixes: string[]): boolean;
export function planVerify(options: { changed: string[] | null; fast: boolean }): VerifyStep[];
