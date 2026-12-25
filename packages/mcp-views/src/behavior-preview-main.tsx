/** @jsxImportSource preact */
import { render } from "preact";

import { connectHostBridge } from "./bridge";
import { BehaviorPreviewView } from "./BehaviorPreviewView";
import "./day.css";

render(<BehaviorPreviewView connect={connectHostBridge("Cadence Behavior preview")} />, document.getElementById("root")!);
