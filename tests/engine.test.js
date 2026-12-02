// Run with:  node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../js/engine.js');

const grid = (rows, cols, inactive = []) => {
  const a = new Array(rows * cols).fill(true);
  inactive.forEach((i) => (a[i] = false));
  return a;
};
const mk = (levels) => levels.map((level, i) => ({ id: 's' + i, name: 'S' + i, level }));

test('R1: two disruptive students side by side cost +100', () => {
  const topo = E.buildTopology(1, 3, grid(1, 3), true);
  const occ = [{ id: 'a', level: 3 }, { id: 'b', level: 4 }, null];
  const r = E.evaluate(topo, occ);
  assert.equal(r.score, 100);
  assert.equal(r.counts.contact, 1);
});

test('R1 also applies diagonally when the option is on, not when off', () => {
  const occ = [{ id: 'a', level: 4 }, null, null, { id: 'b', level: 3 }];
  assert.equal(E.evaluate(E.buildTopology(2, 2, grid(2, 2), true), occ).score, 100);
  assert.equal(E.evaluate(E.buildTopology(2, 2, grid(2, 2), false), occ).score, 0);
});

test('R2: two level-4 students separated by ONE student cost +15', () => {
  const topo = E.buildTopology(1, 3, grid(1, 3), true);
  assert.equal(E.evaluate(topo, [{ level: 4 }, { level: 1 }, { level: 4 }]).score, 15);
  // empty seat in the middle -> no penalty
  assert.equal(E.evaluate(topo, [{ level: 4 }, null, { level: 4 }]).score, 0);
  // level 3 + level 4 separated by a student -> no penalty (rule is level 4 only)
  assert.equal(E.evaluate(topo, [{ level: 3 }, { level: 1 }, { level: 4 }]).score, 0);
});

test('An aisle (inactive cell) breaks contact', () => {
  const topo = E.buildTopology(1, 3, grid(1, 3, [1]), true);
  assert.equal(E.evaluate(topo, [{ level: 4 }, null, { level: 4 }]).score, 0);
});

test('Scenario "standard class": 24 students, 5 disruptive -> optimal score 0', () => {
  const students = mk([1,1,1,1,1,1,1,1,2,2,2,2,2,2,2,2,2,2,2,3,3,3,4,4]);
  const r = E.plan({ rows: 5, cols: 6, active: grid(5, 6), diagonal: true, students, locked: [], seed: 1 });
  assert.equal(r.score, 0);
  assert.equal(r.status, 'optimal');
  assert.equal(r.placement.filter(Boolean).length, 24);
});

test('Scenario "tight room": 9 disruptive in 30 seats (the theoretical maximum) still reaches 0', () => {
  const students = mk([1,1,1,1,1,1,1,1,2,2,2,2,2,2,2,2,3,3,3,3,3,4,4,4,4]);
  const r = E.plan({ rows: 5, cols: 6, active: grid(5, 6), diagonal: true, students, locked: [], seed: 7 });
  assert.equal(r.score, 0);
});

test('Scenario "impossible": 12 disruptive in a 4x4 room -> contacts proven unavoidable', () => {
  const students = mk([1,1,1,1,3,3,3,3,3,3,4,4,4,4,4,4]);
  const r = E.plan({ rows: 4, cols: 4, active: grid(4, 4), diagonal: true, students, locked: [], seed: 3 });
  assert.ok(r.score >= 100);
  assert.equal(r.status, 'best');
  assert.equal(r.proof, 'contactUnavoidable');
});

test('Locked students stay where the teacher put them', () => {
  const students = mk([1, 1, 2, 3, 4]);
  const locked = [{ cell: 0, student: { id: 'L', name: 'Locked', level: 4 } }];
  const r = E.plan({ rows: 3, cols: 4, active: grid(3, 4), diagonal: true, students, locked, seed: 5 });
  assert.equal(r.placement[0], 'L');
  assert.equal(r.score, 0);
});

test('More students than seats -> overflow reported, nobody lost', () => {
  const students = mk([1, 1, 1, 2, 2, 3]);
  const r = E.plan({ rows: 2, cols: 2, active: grid(2, 2), diagonal: true, students, locked: [], seed: 2 });
  assert.equal(r.placement.filter(Boolean).length + r.unplaced.length, 6);
  assert.ok(r.placement.includes('s5'), 'disruptive students are seated first');
});

test('R4: two students the teacher wants apart cost +100 when they touch (any level)', () => {
  const topo = E.buildTopology(1, 3, grid(1, 3), true);
  topo.apart = E.makeApart([['a', 'b']]);
  assert.equal(E.evaluate(topo, [{ id: 'a', level: 1 }, { id: 'b', level: 2 }, null]).score, 100);
  assert.equal(E.evaluate(topo, [{ id: 'a', level: 1 }, null, { id: 'b', level: 2 }]).score, 0);
});

test('Keep-apart rules are respected by the planner, even for calm students', () => {
  const students = mk([1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 3, 4]);
  const apart = [['s0', 's1'], ['s0', 's2'], ['s4', 's5'], ['s10', 's6']];
  for (let seed = 1; seed <= 15; seed++) {
    const r = E.plan({ rows: 3, cols: 5, active: grid(3, 5), diagonal: true, students, locked: [], apart, seed });
    assert.equal(r.score, 0, 'seed ' + seed);
    assert.equal(r.counts.apart, 0);
  }
});

test('Keep-apart works around a locked student', () => {
  const students = mk([1, 2, 2, 2, 2]);
  const locked = [{ cell: 0, student: { id: 'L', name: 'Locked', level: 1 } }];
  const r = E.plan({ rows: 2, cols: 3, active: grid(2, 3), diagonal: true, students, locked, apart: [['L', 's0']], seed: 4 });
  assert.equal(r.score, 0);
  assert.ok(![1, 3, 4].includes(r.placement.indexOf('s0')), 's0 is not next to the locked student');
});
