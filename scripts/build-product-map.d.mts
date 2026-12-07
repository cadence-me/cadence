export function runProductMapCommand(
  argv: string[],
  output?: {
    log?: (line: string) => void;
    error?: (line: string) => void;
    buildResult?: {
      map: {
        counts: { nodes: Record<string, number> };
        nodes: Array<{ id: string; kind: string; name?: string }>;
        links: Array<{ type: string; from: string; to: string; grade: string; source: string }>;
        warnings: Record<string, string[]>;
      };
      scanned: number;
      errors?: string[];
    };
  },
): number;
