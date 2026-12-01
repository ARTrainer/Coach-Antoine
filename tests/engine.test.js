// Reference tests for the costing engine. Run: node --test tests/
// The engine and the default rules are read straight from the prototype HTML, so the tests always cover what users run.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'prototype', 'should-cost.html'), 'utf8');
const engineSrc = html.match(/<script id="engine">([\s\S]*?)<\/script>/)[1];
const rulesSrc = html.match(/<script type="application\/json" id="rules-default">([\s\S]*?)<\/script>/)[1];
const Engine = new Function('module', engineSrc + '\nreturn Engine;')({});
const rules = () => JSON.parse(rulesSrc);
const near = (a, b, tol = 0.01, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} expected ${b}, got ${a}`);

const flange = () => ({ id: 'f', ref: 'P-101', name: 'Mounting flange', type: 'made', qty: 1, process: 'milling', material: '316L',
  geom: { volume: 110, x: 120, y: 80, z: 25, surface: 420 }, tol: 'fine', ra: 1.6, complexity: 3, setups: 2, options: {}, ops: {} });
const bracket = () => ({ id: 'b', ref: 'P-102', name: 'Bracket', type: 'made', qty: 1, process: 'lpbf', material: 'Ti6Al4V',
  geom: { volume: 38, x: 90, y: 60, z: 70, surface: 310 }, tol: 'standard', ra: 6.3, complexity: 4, setups: 4, options: {}, ops: {} });
const proj = (root, extra = {}) => ({ name: 't', country: 'FR', Q: 10, qtys: [1, 10, 100, 1000], margin: 0.12, contingency: 0.08, overhead_conv: '', overhead_mat: '', logistics: false, cert: false, root, ...extra });
const sumLines = (r, filter) => r.lines.filter(filter).reduce((a, l) => a + l.perRoot, 0);

test('heat treatment pricing modes', () => {
  const R = rules();
  near(Engine.treatCost(R.heat_treatments.stress_relief_air, 10, 0, 10).cost, 228, 1e-9, 'batch: 220 + 10 kg × 0.8');
  near(Engine.treatCost(R.heat_treatments.stress_relief_air, 400, 0, 10).cost, 2 * 220 + 400 * 0.8, 1e-9, 'two batches above 300 kg');
  near(Engine.treatCost(R.heat_treatments.hip, 5, 0, 10).cost, 1100, 1e-9, 'HIP minimum charge');
  near(Engine.treatCost(R.surface_treatments.passivation, 0, 200, 10).cost, 180, 1e-9, '200 dm² × 0.9');
});

test('machined 316L flange, Q = 10 — step-by-step reference', () => {
  const R = rules(), r = Engine.compute(proj(flange()), R, 10);
  // Stock: (120+6)×(80+6)×(25+6) mm = 335.916 cm³ → 2.6806 kg × 7.5 €/kg = 20.10 €
  const stock = r.lines.find(l => l.label.startsWith('Raw stock'));
  const kScrap = 1 / (1 - 0.02);
  near(stock.unit / kScrap, 335.916 * 7.98 / 1000 * 7.5, 0.001, 'stock cost');
  // Cutting time: rough 225.916/12 = 18.826 min; finish 420×0.02×1.8 = 15.12 min; ×1.35×1.15×1.1 = 1.70775; + 2×2 min load
  const tExp = (225.916 / 12 + 15.12) * 1.35 * 1.15 * 1.1 + 4;
  const cut = r.nodes[0].ops.find(o => o.key === 'cut');
  near(cut.unit_min, tExp, 0.001, 'cycle time');
  assert.equal(r.nodes[0].info.machine, 'mill3');
  // Machine line = t/60 × 20 €/h, scaled by 1/(1−2 % scrap)
  const mach = r.lines.find(l => l.op === 'cut' && l.cat === 'machine' && l.unit > 0);
  near(mach.unit, tExp / 60 * 20 * kScrap, 0.001, 'machine cost');
  // Lot costs: setup 2 × 1 h × (20 + 46) + programming 2.5 h × 58 = 277 € → 27.70 €/part at Q=10
  const lot = r.lines.reduce((a, l) => a + l.lot, 0);
  near(lot, 2 * 1 * (20 + 46) + 2.5 * 58, 1e-9, 'lot costs');
  // Category totals add up to direct cost; price = (cost × 1.08) × 1.12
  const sumCats = Object.values(r.cats).reduce((a, b) => a + b, 0);
  near(sumCats, r.direct, 1e-9);
  near(r.price, r.cost * 1.08 * 1.12, 1e-9);
  assert.ok(r.cost > 90 && r.cost < 160, `flange cost price in a plausible band, got ${r.cost}`);
});

test('quantity effect: unit cost decreases along the ladder', () => {
  const lad = Engine.ladder(proj(flange()), rules(), [1, 10, 100, 1000]);
  for (let i = 1; i < lad.length; i++) assert.ok(lad[i].cost < lad[i - 1].cost, `Q${lad[i].Q} cheaper than Q${lad[i - 1].Q}`);
});

test('LPBF nesting: parts per plate and build count', () => {
  const R = rules();
  // plate 250×250 × 0.6 = 37 500 mm² ÷ (95×65) = 6.07 → 6 parts per plate
  let r = Engine.compute(proj(bracket()), R, 6);
  assert.equal(r.nodes[0].info.perPlate, 6); assert.equal(r.nodes[0].info.builds, 1);
  r = Engine.compute(proj(bracket()), R, 10);
  assert.equal(r.nodes[0].info.builds, 2); near(r.nodes[0].info.nb, 5, 1e-9);
  // Q=6 (full plate) is cheaper per part than Q=1
  assert.ok(Engine.compute(proj(bracket()), R, 6).cost < Engine.compute(proj(bracket()), R, 1).cost / 1.5);
});

test('BOM roll-up: assembly = children × qty (with assembly scrap) + own operations', () => {
  const R = rules();
  const root = { id: 'a', ref: 'A', name: 'Assy', type: 'assembly', qty: 1, assy: { fasteners: 4 }, options: {}, ops: {},
    children: [flange(), { id: 's', ref: 'S', name: 'Screw', type: 'purchased', qty: 4, price: 0.5, lot_fee: 0, mass: 0.005, options: {}, ops: {} }] };
  const r = Engine.compute(proj(root), R, 10);
  const top = r.nodes.find(n => n.id === 'a');
  near(sumLines(r, () => true), top.unitCost, 1e-6, 'lines add up to the top unit cost');
  const k = 1 / (1 - 0.01);
  const screw = r.nodes.find(n => n.id === 's');
  near(screw.mult, 4 * k, 1e-9, 'screw quantity per top includes assembly scrap');
  near(screw.unitCost, 0.5 * 1.08, 1e-9, 'bought part with 8 % handling');
});

test('routing override: typed time is used and becomes confidence A', () => {
  const R = rules(), f = flange(); f.ops = { cut: { unit_min: 30 } };
  const r = Engine.compute(proj(f), R, 10);
  const mach = r.lines.find(l => l.op === 'cut' && l.cat === 'machine' && l.unit > 0);
  near(mach.unit, 30 / 60 * 20 / (1 - 0.02), 1e-9);
  assert.equal(mach.c, 'B', 'worst of A (user) and B (machine rate)');
});

test('subcontracting an operation replaces internal costs by the quote', () => {
  const R = rules(), f = flange(); f.ops = { cut: { sub_on: true, sub_unit: 40, sub_lot: 100 } };
  const r = Engine.compute(proj(f), R, 10);
  assert.equal(r.lines.filter(l => l.op === 'cut' && l.cat === 'machine').length, 0);
  const sub = r.lines.find(l => l.op === 'cut');
  near(sub.unit, 40 / (1 - 0.02), 1e-9); near(sub.lot, 100, 1e-9);
});

test('country factor changes labour only', () => {
  const R = rules();
  const fr = Engine.compute(proj(flange()), R, 10), pl = Engine.compute(proj(flange(), { country: 'PL' }), R, 10);
  near(pl.cats.labor, fr.cats.labor * 0.38, 1e-6); near(pl.cats.machine, fr.cats.machine, 1e-9); near(pl.cats.material, fr.cats.material, 1e-9);
});

test('expert options: X-ray on assembly priced per lot with minimum', () => {
  const R = rules(), f = flange(); f.options = { ndt: 'xray', ndt_views: 2 };
  const r = Engine.compute(proj(f), R, 1);
  const x = r.lines.find(l => l.op === 'ndt');
  near(x.lot, 250, 1e-9, 'min 250 € > 150 + 1 × 2 × 30');
  assert.equal(x.cat, 'inspection');
});

test('alerts: volume larger than bounding box, MT on stainless', () => {
  const R = rules(), f = flange(); f.geom.volume = 400; f.options = { ndt: 'mpi' };
  const r = Engine.compute(proj(f), R, 10);
  assert.ok(r.alerts.some(a => a.lvl === 'error' && /bounding box/.test(a.msg)));
  assert.ok(r.alerts.some(a => /ferromagnetic/.test(a.msg)));
});

test('process comparison returns two curves and a coherent crossover', () => {
  const R = rules(), c = Engine.compareProcesses(proj(bracket()), R, 'b');
  assert.equal(c.series.length, 2);
  assert.deepEqual(c.series.map(s => s.process), ['lpbf', 'milling']);
  if (c.cross) assert.ok(c.cross >= 1 && c.cross <= 1000);
});
