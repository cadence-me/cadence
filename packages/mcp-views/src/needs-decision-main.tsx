/** @jsxImportSource preact */
import { render } from "preact";

import { connectHostBridge } from "./bridge";
import { NeedsDecisionView } from "./NeedsDecisionView";
import "./day.css";

render(<NeedsDecisionView connect={connectHostBridge("Cadence Needs decision")} />, document.getElementById("root")!);
