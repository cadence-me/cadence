export interface FakeSequenzyServer {
  apiUrl: string;
  snapshot(): Record<string, unknown>;
  close(): Promise<void>;
}

export function startFakeSequenzyServer(options: Record<string, unknown>): Promise<FakeSequenzyServer>;
export function assertFakeSequenzyRunEvidence(input: Record<string, unknown>): void;
