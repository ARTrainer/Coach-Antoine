# Should-Cost Workbench — prototype

Single-file mockup (`should-cost.html`) of the costing tool, with automatic 3D view of each part or assembly (Three.js r128) and LPBF plate nesting view: machining (milling, turning), LPBF additive
manufacturing, multi-level BOM with assembly operations, expert modules (heat / surface treatment, CMM, FAI,
NDT / X-ray, certification, logistics), quantity ladder, machining-vs-AM comparison and engineering-change costing.

## Use
Open `should-cost.html` in Chrome or Edge. Work is kept in the browser (localStorage). STEP import downloads the
OpenCascade WebAssembly engine (`occt-import-js@0.0.23`) from jsDelivr on first use; STL import works offline.

## Structure
- `<script id="rules-default">` — the full ruleset (JSON): every value has a unit, a confidence (A/B/C) and a source.
  Editable in the **Rules** tab; copy the JSON to version it.
- `<script id="engine">` — pure costing engine, no DOM. Modules: `machining`, `lpbf`, `assemblyOps`, `optionOps`,
  all returning operations in one common format that `costOp` turns into cost lines.
- The rest is the UI.

## Tests
`node --test tests/engine.test.js` — reference cases (step-by-step flange, nesting, BOM roll-up, overrides, ...).
