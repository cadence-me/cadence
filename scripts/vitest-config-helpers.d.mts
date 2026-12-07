export function hasPositionalTestFilter(argv: readonly string[]): boolean;
export function isPureNodeTestFile(
  absoluteFile: string,
  options: {
    rootDir: string;
    readFile?: (file: string) => string;
    existsSync?: (file: string) => boolean;
    cache?: Map<string, boolean>;
  },
): boolean;
export function findPureNodeTestFiles(rootDir: string): string[];
