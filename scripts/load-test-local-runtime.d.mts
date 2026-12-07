export interface LocalResourceSample {
  elapsed_milliseconds: number;
  app_rss_bytes: number | null;
  locust_rss_bytes: number | null;
  [metric: string]: number | null;
}

export interface LocalResourceEvidence {
  samples: number;
  resource_samples: LocalResourceSample[];
  breaches: string[];
  [metric: string]: unknown;
}

export function startLocalResourceMonitor(options: {
  appPid: number;
  locustPid: number;
  locustRssRequiredDurationMilliseconds?: number;
  ceilings?: Record<string, number>;
  onBreach?: (breach: string) => void;
}): { stop(): LocalResourceEvidence };

export function sanitizeLocustStageArtifacts(options: {
  prefix: string;
  replacements: unknown[];
  secretNeedles: string[];
}): string[];
