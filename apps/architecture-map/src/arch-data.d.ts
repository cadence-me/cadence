declare module "*.css";

declare module "@arch-data" {
  import type { ArchitectureMapData } from "./types";
  const data: ArchitectureMapData;
  export default data;
}
