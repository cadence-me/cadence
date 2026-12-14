export type DesktopReleaseAcceptanceOptions = {
  appPath: string;
  beforePath: string;
  afterPath: string;
  extraPaths?: string[];
  sameSchema?: boolean;
  expectedSchemaVersion: number;
  secretCanaries: string[];
  commandEnvironment?: NodeJS.ProcessEnv;
};
export function parseDesktopReleaseAcceptanceArguments(argv: string[], environment?: NodeJS.ProcessEnv): Required<DesktopReleaseAcceptanceOptions>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- The evidence is printed JSON; tests read it as such.
export function runDesktopReleaseAcceptance(options: DesktopReleaseAcceptanceOptions): { evidence: any; exitCode: 0 | 1 };
