/** @jsxImportSource preact */
import { render } from "preact";

import { AdherenceView } from "./AdherenceView";
import { connectHostBridge } from "./bridge";
import "./day.css";

render(<AdherenceView connect={connectHostBridge("Cadence adherence")} />, document.getElementById("root")!);
