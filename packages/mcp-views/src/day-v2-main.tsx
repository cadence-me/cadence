/** @jsxImportSource preact */
import { render } from "preact";

import { connectHostBridge } from "./bridge";
import { DayV2View } from "./DayV2View";
import "./day.css";

render(<DayV2View connect={connectHostBridge("Cadence day")} />, document.getElementById("root")!);
