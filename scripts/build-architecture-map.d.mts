import type { ArchitectureMapData } from "../apps/architecture-map/src/types";

export interface ArchitectureMapValidationResult {
  ok: boolean;
  errors: string[];
}

export function generateArchitectureMap(root?: string): ArchitectureMapData;
export function validateArchitectureMap(
  map: ArchitectureMapData,
  root?: string,
): ArchitectureMapValidationResult;
