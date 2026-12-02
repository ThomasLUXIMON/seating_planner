/* UI layer: state, rendering, interactions. The reasoning lives in engine.js. */
(function () {
  'use strict';
  const E = window.SeatEngine;
  const I = window.I18N;
  const t = (k, p) => I.t(k, p);
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  const STORE_KEY = 'seatplanner.classes.v1';
  const WORK_KEY = 'seatplanner.work.v1';
  const LANG_KEY = 'seatplanner.lang';

  const NAMES = ['Lina', 'Paul', 'Emma', 'Louis', 'Mia', 'Adam', 'Arthur', 'Chloé', 'Rose', 'Jade', 'Jules', 'Tom', 'Zoé', 'Léo', 'Hugo',
    'Inès', 'Nathan', 'Léa', 'Gabriel', 'Alice', 'Raphaël', 'Louise', 'Noah', 'Ambre', 'Sacha', 'Anna', 'Ethan', 'Lou', 'Malo', 'Julia',
    'Nina', 'Éden', 'Camille', 'Victor', 'Margaux', 'Timéo', 'Sarah', 'Maël', 'Agathe', 'Liam', 'Manon', 'Aaron', 'Clara', 'Yanis',
    'Lucie', 'Théo', 'Iris', 'Sami', 'Elsa', 'Kenzo', 'Mila', 'Axel', 'Juliette', 'Naël', 'Romane', 'Isaac', 'Célia', 'Marius', 'Lola', 'Ilyes'];

  /* ------------------------------------------------------------------ state */
  const blankState = () => ({
    name: '',
    rows: 5,
    cols: 8,
    active: new Array(40).fill(true),
    seat: new Array(40).fill(null), // cell -> student id
    bench: [], // student ids on the SAS
    students: [], // {id, name, level, locked}
    apart: [], // teacher rules: [[idA, idB], ...] -> never side by side
    settings: { diagonal: true, frontPref: false },
  });

  let state = blankState();
  let selected = null; // student id
  let lastRun = null; // result of SeatEngine.plan
  let runFresh = false; // banner only while the plan is untouched
  let undoStack = [];
  let redoStack = [];
  let newLevel = 2;

  const uid = () => Math.random().toString(36).slice(2, 10);
  const byId = (id) => state.students.find((s) => s.id === id);
  const seatOf = (id) => state.seat.indexOf(id);
  const seatLabel = (i) => `R${Math.floor(i / state.cols) + 1}·C${(i % state.cols) + 1}`;
  const nameOf = (id) => (byId(id) ? byId(id).name : '?');
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const apartOf = (id) => state.apart.filter((p) => p.includes(id)).map((p) => (p[0] === id ? p[1] : p[0]));
  const hasApart = (a, b) => state.apart.some((p) => (p[0] === a && p[1] === b) || (p[0] === b && p[1] === a));

  function locationOf(id) {
    const i = seatOf(id);
    if (i >= 0) return { type: 'cell', i };
    if (state.bench.includes(id)) return { type: 'bench' };
    return { type: 'pool' };
  }

  /* ---------------------------------------------------------- persistence */
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
  };
  const persist = () => store.set(WORK_KEY, state);

  function sanitize(s) {
    const b = blankState();
    if (!s || typeof s !== 'object' || !Array.isArray(s.students)) return null;
    const rows = Math.max(1, Math.min(15, +s.rows || b.rows));
    const cols = Math.max(1, Math.min(15, +s.cols || b.cols));
    const n = rows * cols;
    const students = s.students
      .filter((x) => x && x.id && x.name)
      .map((x) => ({ id: String(x.id), name: String(x.name).slice(0, 30), level: Math.max(1, Math.min(4, +x.level || 2)), locked: !!x.locked }));
    const ids = new Set(students.map((x) => x.id));
    const active = Array.from({ length: n }, (_, i) => (Array.isArray(s.active) && i < s.active.length ? !!s.active[i] : true));
    const seat = Array.from({ length: n }, (_, i) => {
      const v = Array.isArray(s.seat) ? s.seat[i] : null;
      return v && ids.has(v) && active[i] ? v : null;
    });
    const bench = (Array.isArray(s.bench) ? s.bench : []).filter((id) => ids.has(id) && !seat.includes(id));
    const apart = [];
    (Array.isArray(s.apart) ? s.apart : []).forEach((p) => {
      if (!Array.isArray(p) || p.length !== 2 || p[0] === p[1] || !ids.has(p[0]) || !ids.has(p[1])) return;
      if (!apart.some((q) => (q[0] === p[0] && q[1] === p[1]) || (q[0] === p[1] && q[1] === p[0]))) apart.push([p[0], p[1]]);
    });
    return {
      name: String(s.name || '').slice(0, 40), rows, cols, active, seat, bench, students, apart,
      settings: { diagonal: s.settings ? s.settings.diagonal !== false : true, frontPref: !!(s.settings && s.settings.frontPref) },
    };
  }

  /* -------------------------------------------------------------- history */
  function commit(fn, opts = {}) {
    undoStack.push(JSON.stringify(state));
    if (undoStack.length > 150) undoStack.shift();
    redoStack = [];
    fn();
    if (!opts.keepRun) runFresh = false;
    persist();
    render();
  }
  function undo() {
    if (!undoStack.length) return;
    redoStack.push(JSON.stringify(state));
    state = JSON.parse(undoStack.pop());
    afterRestore();
  }
  function redo() {
    if (!redoStack.length) return;
    undoStack.push(JSON.stringify(state));
    state = JSON.parse(redoStack.pop());
    afterRestore();
  }
  function afterRestore() {
    if (selected && !byId(selected)) selected = null;
    runFresh = false;
    persist();
    render();
  }

  /* ------------------------------------------------------------ mutations */
  function detach(id) {
    const i = seatOf(id);
    if (i >= 0) state.seat[i] = null;
    state.bench = state.bench.filter((x) => x !== id);
  }
  function attach(id, loc) {
    if (loc.type === 'cell') state.seat[loc.i] = id;
    else {
      const s = byId(id);
      if (s) s.locked = false;
      if (loc.type === 'bench') state.bench.push(id);
    }
  }
  /** Move a student; if the target seat is taken, the two students swap. */
  function moveStudent(id, target) {
    const from = locationOf(id);
    if (target.type === 'cell') {
      if (!state.active[target.i]) return;
      const other = state.seat[target.i];
      if (other === id) return;
      detach(id);
      if (other) { detach(other); attach(other, from); }
      attach(id, target);
    } else {
      if (from.type === target.type) return;
      detach(id);
      attach(id, target);
    }
  }

  function resize(rows, cols) {
    rows = Math.max(1, Math.min(15, rows | 0));
    cols = Math.max(1, Math.min(15, cols | 0));
    const active = new Array(rows * cols).fill(true);
    const seat = new Array(rows * cols).fill(null);
    for (let r = 0; r < Math.min(rows, state.rows); r++) {
      for (let c = 0; c < Math.min(cols, state.cols); c++) {
        active[r * cols + c] = state.active[r * state.cols + c];
        seat[r * cols + c] = state.seat[r * state.cols + c];
      }
    }
    state.students.forEach((s) => { if (!seat.includes(s.id) && seatOf(s.id) >= 0) s.locked = false; });
    Object.assign(state, { rows, cols, active, seat });
  }

  function applyPreset(kind) {
    const { rows, cols } = state;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let on = true;
        if (kind === 'pairs') on = c % 3 !== 2;
        if (kind === 'triples') on = c % 4 !== 3;
        if (kind === 'u') on = c === 0 || c === cols - 1 || r === rows - 1;
        const i = r * cols + c;
        state.active[i] = on;
        if (!on && state.seat[i]) { const s = byId(state.seat[i]); if (s) s.locked = false; state.seat[i] = null; }
      }
    }
  }

  const activeCount = () => state.active.filter(Boolean).length;

  function ensureCapacity(n) {
    while (activeCount() < n && state.rows < 15) {
      resize(state.rows + 1, state.cols);
    }
  }

  function randomNames(n) {
    const pool = NAMES.slice().sort(() => Math.random() - 0.5);
    return Array.from({ length: n }, (_, i) => (i < pool.length ? pool[i] : pool[i % pool.length] + ' ' + (Math.floor(i / pool.length) + 1)));
  }

  function makeClass(levels) {
    const names = randomNames(levels.length);
    return levels.map((level, i) => ({ id: uid(), name: names[i], level, locked: false }));
  }

  function testLevels(count, mixPct) {
    const nDis = Math.round((count * mixPct) / 100);
    const n4 = Math.round(nDis * 0.4);
    const n3 = nDis - n4;
    const calm = count - nDis;
    const n1 = Math.round(calm * 0.45);
    const levels = [...Array(n1).fill(1), ...Array(calm - n1).fill(2), ...Array(n3).fill(3), ...Array(n4).fill(4)];
    return levels.sort(() => Math.random() - 0.5);
  }

  function loadScenario(kind) {
    const s = blankState();
    let levels;
    if (kind === 'standard') {
      Object.assign(s, { rows: 5, cols: 8 });
      levels = [...Array(9).fill(1), ...Array(10).fill(2), 3, 3, 3, 4, 4];
      s.name = t('scenStandard');
    } else if (kind === 'tight') {
      Object.assign(s, { rows: 5, cols: 6 });
      levels = [...Array(8).fill(1), ...Array(9).fill(2), 3, 3, 3, 3, 3, 4, 4, 4, 4];
      s.name = t('scenTight');
    } else {
      Object.assign(s, { rows: 4, cols: 4 });
      levels = [1, 1, 2, 2, 3, 3, 3, 3, 3, 3, 4, 4, 4, 4, 4, 4];
      s.name = t('scenImpossible');
    }
    const n = s.rows * s.cols;
    s.active = new Array(n).fill(true);
    s.seat = new Array(n).fill(null);
    if (kind === 'standard') for (let i = 0; i < n; i++) s.active[i] = (i % s.cols) % 3 !== 2; // desks of 2 + aisles
    s.students = makeClass(levels.sort(() => Math.random() - 0.5));
    if (kind === 'standard') {
      const calm = s.students.filter((x) => x.level <= 2);
      s.apart = [[calm[0].id, calm[1].id]]; // demo: two calm friends who chat together
    }
    return s;
  }

  /* ------------------------------------------------------------ reasoning */
  function occupants() {
    return state.seat.map((id) => {
      const s = id && byId(id);
      return s ? { id: s.id, name: s.name, level: s.level } : null;
    });
  }
  function currentEvaluation() {
    const topo = E.buildTopology(state.rows, state.cols, state.active, state.settings.diagonal);
    topo.apart = E.makeApart(state.apart);
    return E.evaluate(topo, occupants());
  }

  function generate() {
    const bench = new Set(state.bench);
    const lockedStudents = state.students.filter((s) => s.locked && seatOf(s.id) >= 0);
    const lockedIds = new Set(lockedStudents.map((s) => s.id));
    const toPlace = state.students.filter((s) => !bench.has(s.id) && !lockedIds.has(s.id));
    if (!toPlace.length && !lockedStudents.length) { toast(t('toastNoStudents'), 'warn'); return; }

    const res = E.plan({
      rows: state.rows,
      cols: state.cols,
      active: state.active,
      diagonal: state.settings.diagonal,
      frontPref: state.settings.frontPref,
      students: toPlace.map((s) => ({ id: s.id, name: s.name, level: s.level })),
      apart: state.apart,
      locked: lockedStudents.map((s) => ({ cell: seatOf(s.id), student: { id: s.id, name: s.name, level: s.level } })),
    });
    commit(() => { state.seat = res.placement; }, { keepRun: true });
    lastRun = res;
    runFresh = true;
    selected = null;
    render();
    toast(t('toastGenerated', { score: res.score }), res.score === 0 ? 'ok' : res.score >= 100 ? 'bad' : 'warn');
    if (res.unplaced.length) toast(t('toastUnplaced', { n: res.unplaced.length }), 'warn');
  }

  /* ------------------------------------------------------------ rendering */
  function render() {
    I.apply();
    renderTopbar();
    renderStudents();
    renderApart();
    renderRoomInputs();
    renderGrid();
    renderTrays();
    renderSelection();
    renderAnalysis();
    renderTrace();
    renderSaved();
  }

  let evalCache = null;
  function renderTopbar() {
    evalCache = currentEvaluation();
    const v = $('#scoreValue');
    const anySeated = state.seat.some(Boolean);
    v.textContent = anySeated ? evalCache.score : '–';
    const pill = $('#scorePill');
    pill.classList.toggle('good', anySeated && evalCache.score === 0);
    pill.classList.toggle('warn', evalCache.score > 0 && evalCache.score < 100);
    pill.classList.toggle('bad', evalCache.score >= 100);
    $('#undoBtn').disabled = !undoStack.length;
    $('#redoBtn').disabled = !redoStack.length;
    $$('.lang-switch button').forEach((b) => b.classList.toggle('active', b.dataset.lang === I.lang));

    const banner = $('#statusBanner');
    if (lastRun && runFresh) {
      const ok = lastRun.status === 'optimal';
      const proof = { strictSolution: 'prStrict', zeroFound: 'prZero', contactUnavoidable: 'prContact' }[lastRun.proof] || 'prNone';
      banner.className = 'status-banner ' + (ok ? 'ok' : lastRun.score >= 100 ? 'bad' : 'warn');
      banner.innerHTML = `<b>${ok ? '✓' : '⚠'} ${t(ok ? 'stOptimal' : 'stBest')} — ${t('score')} ${lastRun.score}</b><span>${t(proof)}</span>`;
      banner.hidden = false;
    } else banner.hidden = true;
  }

  function levelPicker(el, value, compact) {
    el.innerHTML = [1, 2, 3, 4]
      .map((l) => `<button type="button" role="radio" aria-checked="${l === value}" class="lvl-btn l${l} ${l === value ? 'on' : ''}" data-level="${l}" title="${esc(t('lvl' + l))}"><b>${l}</b>${compact ? '' : `<span>${esc(t('lvl' + l))}</span>`}</button>`)
      .join('');
  }

  function renderStudents() {
    levelPicker($('#newLevel'), newLevel, false);
    const list = $('#studentList');
    $('#studentCount').textContent = state.students.length;
    const dist = [1, 2, 3, 4].map((l) => state.students.filter((s) => s.level === l).length);
    $('#distBar').innerHTML = state.students.length
      ? dist.map((n, k) => (n ? `<span class="l${k + 1}" style="flex:${n}" title="${esc(t('lvl' + (k + 1)))}: ${n}">${n}</span>` : '')).join('')
      : '';
    if (!state.students.length) {
      list.innerHTML = `<li class="empty">${esc(t('emptyList'))}</li>`;
      return;
    }
    const focused = document.activeElement && document.activeElement.closest && document.activeElement.closest('#studentList') ? document.activeElement.dataset.focusKey : null;
    list.innerHTML = state.students
      .map((s) => {
        const loc = locationOf(s.id);
        const where = loc.type === 'cell' ? seatLabel(loc.i) : loc.type === 'bench' ? '🧊 ' + t('whereBench') : t('whereNone');
        return `<li data-sid="${s.id}" class="${selected === s.id ? 'sel' : ''}" draggable="true">
          <span class="dot l${s.level}"></span>
          <input class="name-in" value="${esc(s.name)}" maxlength="30" data-focus-key="n-${s.id}" aria-label="name" />
          <select class="lvl-sel l${s.level}" data-focus-key="l-${s.id}" aria-label="${esc(t('level'))}">
            ${[1, 2, 3, 4].map((l) => `<option value="${l}" ${l === s.level ? 'selected' : ''}>${l} · ${esc(t('lvl' + l))}</option>`).join('')}
          </select>
          <span class="where w-${loc.type}">${s.locked ? '🔒 ' : ''}${apartOf(s.id).length ? `<span class="apart-mark" title="${esc(t('apartMark', { names: apartOf(s.id).map(nameOf).join(', ') }))}">🚫</span> ` : ''}${esc(where)}</span>
          <button type="button" class="del" title="${esc(t('removeStudent'))}">✕</button>
        </li>`;
      })
      .join('');
    if (focused) { const el = list.querySelector(`[data-focus-key="${focused}"]`); if (el) el.focus(); }
  }

  function renderApart() {
    const opts = `<option value="">${esc(t('apartChoose'))}</option>` +
      state.students.slice().sort((a, b) => a.name.localeCompare(b.name)).map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
    ['#apartA', '#apartB'].forEach((sel) => {
      const el = $(sel), prev = el.value;
      el.innerHTML = opts;
      if (byId(prev)) el.value = prev;
    });
    const broken = new Set(evalCache.violations.filter((v) => v.rule === 'apart').map((v) => [state.seat[v.a], state.seat[v.b]].sort().join('|')));
    $('#apartList').innerHTML = state.apart.length
      ? state.apart.map((p, k) => `<li class="${broken.has(p.slice().sort().join('|')) ? 'broken' : 'ok'}">
          <span>${esc(nameOf(p[0]))}</span><span class="vs">↔</span><span>${esc(nameOf(p[1]))}</span>
          <button type="button" class="del" data-pair="${k}" title="${esc(t('delete'))}">✕</button></li>`).join('')
      : `<li class="empty">${esc(t('apartNone'))}</li>`;
  }

  function renderRoomInputs() {
    if (document.activeElement !== $('#rowsInput')) $('#rowsInput').value = state.rows;
    if (document.activeElement !== $('#colsInput')) $('#colsInput').value = state.cols;
    $('#optDiagonal').checked = state.settings.diagonal;
    $('#optFront').checked = state.settings.frontPref;
    if (document.activeElement !== $('#className')) $('#className').value = state.name;
  }

  function renderGrid() {
    const grid = $('#grid');
    grid.style.gridTemplateColumns = `repeat(${state.cols}, var(--cell-w))`;
    grid.classList.toggle('has-selection', !!selected);
    const hit = new Map();
    evalCache.violations.forEach((v) => {
      const rank = { gap: 1, apart: 2, contact: 3 };
      [v.a, v.b].forEach((c) => { if (!hit.has(c) || rank[v.rule] > rank[hit.get(c)]) hit.set(c, v.rule); });
    });
    let html = '';
    for (let i = 0; i < state.rows * state.cols; i++) {
      const id = state.seat[i];
      if (!state.active[i]) {
        html += `<div class="cell off" data-i="${i}" title="${esc(t('inactive'))}"><span class="plus">+</span></div>`;
      } else if (!id) {
        html += `<div class="cell seat empty" data-i="${i}" title="${seatLabel(i)}"><span class="free">${esc(t('free'))}</span></div>`;
      } else {
        const s = byId(id);
        const h = hit.get(i);
        html += `<div class="cell seat filled l${s.level} ${selected === id ? 'sel' : ''} ${h ? 'hit-' + h : ''} ${s.locked ? 'locked' : ''}" data-i="${i}" data-sid="${id}" draggable="true" title="${esc(s.name)} · ${t('lvlShort')} ${s.level} · ${seatLabel(i)}">
          <span class="nm">${esc(s.name)}</span><span class="lv">${s.level}</span>${s.locked ? '<span class="lock">🔒</span>' : ''}${apartOf(id).length ? `<span class="apart-mark" title="${esc(t('apartMark', { names: apartOf(id).map(nameOf).join(', ') }))}">🚫</span>` : ''}</div>`;
      }
    }
    grid.innerHTML = html;
    requestAnimationFrame(drawConflicts);
  }

  function drawConflicts() {
    const svg = $('#conflictLayer');
    const wrap = $('#gridWrap');
    svg.setAttribute('width', wrap.scrollWidth);
    svg.setAttribute('height', wrap.scrollHeight);
    const center = (i) => {
      const el = $(`#grid .cell[data-i="${i}"]`);
      return el ? [el.offsetLeft + el.offsetWidth / 2, el.offsetTop + el.offsetHeight / 2] : [0, 0];
    };
    svg.innerHTML = evalCache.violations
      .map((v, k) => {
        const [x1, y1] = center(v.a);
        const [x2, y2] = center(v.b);
        return `<line data-v="${k}" class="${v.rule}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" />`;
      })
      .join('');
  }

  function chip(s) {
    return `<button type="button" class="chip l${s.level} ${selected === s.id ? 'sel' : ''}" data-sid="${s.id}" draggable="true"><b>${s.level}</b>${esc(s.name)}</button>`;
  }
  function renderTrays() {
    const pool = state.students.filter((s) => locationOf(s.id).type === 'pool');
    const bench = state.bench.map(byId).filter(Boolean);
    $('#poolCount').textContent = pool.length;
    $('#benchCount').textContent = bench.length;
    $('#poolChips').innerHTML = pool.length ? pool.map(chip).join('') : `<span class="drop-hint">${esc(t('dropHere'))}</span>`;
    $('#benchChips').innerHTML = bench.length ? bench.map(chip).join('') : `<span class="drop-hint">${esc(t('dropHere'))}</span>`;
    $$('.tray').forEach((tr) => tr.classList.toggle('can-drop', !!selected));
  }

  function renderSelection() {
    const bar = $('#selectionBar');
    const s = selected && byId(selected);
    if (!s) { bar.hidden = true; return; }
    bar.hidden = false;
    const loc = locationOf(s.id);
    $('#selDot').className = 'sel-dot l' + s.level;
    if (document.activeElement !== $('#selName')) $('#selName').value = s.name;
    levelPicker($('#selLevel'), s.level, true);
    const lockBtn = $('#selLock');
    lockBtn.hidden = loc.type !== 'cell';
    lockBtn.textContent = s.locked ? '🔓 ' + t('unlock') : '🔒 ' + t('lock');
    const others = state.students.filter((x) => x.id !== s.id && !hasApart(s.id, x.id));
    $('#selApart').innerHTML = `<option value="">🚫 ${esc(t('apartFrom'))}</option>` + others.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('');
    $('#selApart').hidden = !others.length;
    $('#selBench').hidden = loc.type === 'bench';
    $('#selUnseat').hidden = loc.type === 'pool';
  }

  function renderAnalysis() {
    const ev = evalCache;
    const bd = $('#breakdown');
    const vl = $('#violations');
    if (!state.seat.some(Boolean)) {
      bd.innerHTML = '';
      vl.innerHTML = `<li class="muted">${esc(t('explainNoPlan'))}</li>`;
      return;
    }
    bd.innerHTML = `
      <div class="big ${ev.score === 0 ? 'good' : ev.score >= 100 ? 'bad' : 'warn'}">${ev.score}</div>
      <div class="terms">
        <span class="term r1">🔴 ${ev.counts.contact} × 100 = <b>${ev.counts.contact * 100}</b></span>
        <span class="term r2">🟠 ${ev.counts.gap} × 15 = <b>${ev.counts.gap * 15}</b></span>
        <span class="term r4">🚫 ${ev.counts.apart} × 100 = <b>${ev.counts.apart * 100}</b></span>
        <span class="term r3">🧊 ${state.bench.length} ${esc(t('students'))}</span>
      </div>`;
    if (!ev.violations.length) {
      vl.innerHTML = `<li class="ok">${esc(t('explainEmpty'))}</li>`;
      return;
    }
    vl.innerHTML = ev.violations
      .map((v, k) => {
        const a = byId(state.seat[v.a]);
        const b = byId(state.seat[v.b]);
        const A = `<b>${esc(a.name)}</b>`, B = `<b>${esc(b.name)}</b>`;
        const txt = v.rule === 'contact' ? t('vContact', { a: A, b: B, la: a.level, lb: b.level })
          : v.rule === 'apart' ? t('vApart', { a: A, b: B })
          : t('vGap', { a: A, b: B, m: `<b>${esc(nameOf(state.seat[v.middle]))}</b>` });
        return `<li data-v="${k}" class="${v.rule}"><span class="rule">${E.RULES[v.rule].id}</span><span class="txt">${txt}</span><span class="pts">+${v.points}</span></li>`;
      })
      .join('');
  }

  function renderTrace() {
    const stats = $('#traceStats');
    const list = $('#trace');
    if (!lastRun) {
      stats.innerHTML = '';
      list.innerHTML = `<li class="muted">${esc(t('traceEmpty'))}</li>`;
      return;
    }
    const st = lastRun.stats;
    stats.innerHTML = `
      <span><b>${t('mode' + st.mode)}</b>${esc(t('statMode'))}</span>
      <span><b>${st.nodes}</b>${esc(t('statNodes'))}</span>
      <span><b>${st.backtracks}</b>${esc(t('statBacktracks'))}</span>
      <span><b>${st.ms} ms</b>${esc(t('statTime'))}</span>`;
    const line = (e) => {
      const p = Object.assign({}, e);
      if (e.student) p.name = esc(nameOf(e.student));
      if (e.cell != null) p.seat = seatLabel(e.cell);
      let key = 'tr_' + e.t;
      if (e.t === 'phase') key = 'tr_phase_' + e.phase;
      const indent = e.depth != null ? Math.min(e.depth, 12) : 0;
      return `<li class="ev ${e.t}" style="--d:${indent}">${t(key, p)}</li>`;
    };
    list.innerHTML = lastRun.trace.map(line).join('') + (lastRun.traceOmitted ? `<li class="ev muted">${t('omitted', { n: lastRun.traceOmitted })}</li>` : '');
  }

  function renderSaved() {
    const classes = store.get(STORE_KEY, {});
    const names = Object.keys(classes).sort((a, b) => a.localeCompare(b));
    const sel = $('#savedSelect');
    const prev = sel.value;
    sel.innerHTML = names.length
      ? names.map((n) => `<option value="${esc(n)}">${esc(n)} (${classes[n].students.length})</option>`).join('')
      : `<option value="">${esc(t('noSaved'))}</option>`;
    if (names.includes(prev)) sel.value = prev;
    else if (names.includes(state.name)) sel.value = state.name;
  }

  /* --------------------------------------------------------------- toasts */
  function toast(msg, kind = 'info') {
    const el = document.createElement('div');
    el.className = 'toast ' + kind;
    el.textContent = msg;
    $('#toasts').appendChild(el);
    setTimeout(() => el.classList.add('out'), 2600);
    setTimeout(() => el.remove(), 3100);
  }

  /* --------------------------------------------------------------- events */
  function select(id) {
    selected = selected === id ? null : id;
    render();
  }

  function onCellClick(i) {
    const occ = state.seat[i];
    if (!state.active[i]) {
      commit(() => { state.active[i] = true; });
      return;
    }
    if (occ) {
      if (!selected || selected === occ) return select(occ);
      const id = selected;
      selected = null;
      commit(() => moveStudent(id, { type: 'cell', i }));
      return;
    }
    if (selected) {
      const id = selected;
      selected = null;
      commit(() => moveStudent(id, { type: 'cell', i }));
    } else {
      commit(() => { state.active[i] = false; });
    }
  }

  function bind() {
    // language
    $$('.lang-switch button').forEach((b) => b.addEventListener('click', () => {
      I.lang = b.dataset.lang;
      store.set(LANG_KEY, I.lang);
      render();
    }));

    // tabs
    $$('.tabs [data-tab]').forEach((b) => b.addEventListener('click', () => {
      $$('.tabs [data-tab]').forEach((x) => x.classList.toggle('active', x === b));
      $$('.tab-panel').forEach((p) => p.classList.toggle('active', p.dataset.panel === b.dataset.tab));
    }));

    // score dialog
    $('#scorePill').addEventListener('click', () => $('#scoreDialog').showModal());

    // undo / redo
    $('#undoBtn').addEventListener('click', undo);
    $('#redoBtn').addEventListener('click', redo);
    document.addEventListener('keydown', (e) => {
      const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
      if (e.key === 'Escape' && selected) { selected = null; render(); }
      if (typing) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
    });

    // add student
    $('#newLevel').addEventListener('click', (e) => {
      const b = e.target.closest('[data-level]');
      if (!b) return;
      newLevel = +b.dataset.level;
      levelPicker($('#newLevel'), newLevel, false);
    });
    $('#addForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const name = $('#newName').value.trim();
      if (!name) return;
      commit(() => state.students.push({ id: uid(), name, level: newLevel, locked: false }));
      $('#newName').value = '';
      $('#newName').focus();
    });

    // bulk paste
    $('#bulkBtn').addEventListener('click', () => { $('#bulkText').value = ''; $('#bulkDialog').showModal(); });
    $('#bulkDialog').addEventListener('close', () => {
      if ($('#bulkDialog').returnValue !== 'ok') return;
      const rows = $('#bulkText').value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const parsed = rows.map((l) => {
        const m = l.match(/^(.*?)[\s]*[,;\t][\s]*([1-4])\s*$/);
        return m ? { name: m[1].trim(), level: +m[2] } : { name: l.replace(/[,;\t]+$/, ''), level: 2 };
      }).filter((x) => x.name);
      if (parsed.length) commit(() => parsed.forEach((p) => state.students.push({ id: uid(), name: p.name.slice(0, 30), level: p.level, locked: false })));
    });

    // student list (rename / level / delete / select)
    const list = $('#studentList');
    list.addEventListener('change', (e) => {
      const li = e.target.closest('[data-sid]');
      if (!li) return;
      const s = byId(li.dataset.sid);
      if (e.target.classList.contains('name-in')) {
        const v = e.target.value.trim();
        if (v && v !== s.name) commit(() => { s.name = v.slice(0, 30); });
        else e.target.value = s.name;
      }
      if (e.target.classList.contains('lvl-sel')) commit(() => { s.level = +e.target.value; });
    });
    list.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.classList.contains('name-in')) e.target.blur(); });
    list.addEventListener('click', (e) => {
      const li = e.target.closest('[data-sid]');
      if (!li) return;
      const id = li.dataset.sid;
      if (e.target.closest('.del')) {
        if (selected === id) selected = null;
        commit(() => {
          detach(id);
          state.students = state.students.filter((s) => s.id !== id);
          state.apart = state.apart.filter((p) => !p.includes(id));
        });
        return;
      }
      if (e.target.closest('input, select')) return;
      select(id);
    });

    // grid
    $('#grid').addEventListener('click', (e) => {
      const cell = e.target.closest('.cell');
      if (cell) onCellClick(+cell.dataset.i);
    });

    // trays
    $$('.tray').forEach((tray) => tray.addEventListener('click', (e) => {
      const c = e.target.closest('[data-sid]');
      if (c) return select(c.dataset.sid);
      if (selected) {
        const id = selected;
        selected = null;
        commit(() => moveStudent(id, { type: tray.dataset.tray }));
      }
    }));

    // drag & drop (cells, chips, list rows)
    document.addEventListener('dragstart', (e) => {
      const src = e.target.closest && e.target.closest('[data-sid][draggable="true"]');
      if (!src) return;
      e.dataTransfer.setData('text/plain', src.dataset.sid);
      e.dataTransfer.effectAllowed = 'move';
      src.classList.add('dragging');
      document.body.classList.add('is-dragging');
    });
    document.addEventListener('dragend', () => {
      $$('.dragging, .drop-over').forEach((el) => el.classList.remove('dragging', 'drop-over'));
      document.body.classList.remove('is-dragging');
    });
    const dropTarget = (el) => el.closest && (el.closest('.cell.seat') || el.closest('.tray'));
    document.addEventListener('dragover', (e) => {
      const tg = dropTarget(e.target);
      if (!tg) return;
      e.preventDefault();
      $$('.drop-over').forEach((x) => x !== tg && x.classList.remove('drop-over'));
      tg.classList.add('drop-over');
    });
    document.addEventListener('drop', (e) => {
      const tg = dropTarget(e.target);
      if (!tg) return;
      e.preventDefault();
      const id = e.dataTransfer.getData('text/plain');
      if (!byId(id)) return;
      const target = tg.classList.contains('cell') ? { type: 'cell', i: +tg.dataset.i } : { type: tg.dataset.tray };
      selected = null;
      commit(() => moveStudent(id, target));
    });

    // hover a violation -> highlight seats
    $('#violations').addEventListener('mouseover', (e) => {
      const li = e.target.closest('[data-v]');
      $$('.cell.focus').forEach((c) => c.classList.remove('focus'));
      $$('#conflictLayer line').forEach((l) => l.classList.toggle('focus', li && l.dataset.v === li.dataset.v));
      if (!li) return;
      const v = evalCache.violations[+li.dataset.v];
      [v.a, v.b, v.middle].filter((x) => x != null).forEach((i) => { const c = $(`#grid .cell[data-i="${i}"]`); if (c) c.classList.add('focus'); });
    });
    $('#violations').addEventListener('mouseleave', () => {
      $$('.cell.focus').forEach((c) => c.classList.remove('focus'));
      $$('#conflictLayer line.focus').forEach((l) => l.classList.remove('focus'));
    });

    // selection bar
    $('#selClose').addEventListener('click', () => { selected = null; render(); });
    $('#selLevel').addEventListener('click', (e) => {
      const b = e.target.closest('[data-level]');
      const s = byId(selected);
      if (b && s) commit(() => { s.level = +b.dataset.level; }, { keepRun: false });
    });
    $('#selName').addEventListener('change', (e) => {
      const s = byId(selected);
      const v = e.target.value.trim();
      if (s && v) commit(() => { s.name = v.slice(0, 30); });
    });
    $('#selName').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
    $('#selLock').addEventListener('click', () => { const s = byId(selected); if (s) commit(() => { s.locked = !s.locked; }, { keepRun: true }); });
    $('#selBench').addEventListener('click', () => { const id = selected; selected = null; commit(() => moveStudent(id, { type: 'bench' })); });
    $('#selUnseat').addEventListener('click', () => { const id = selected; selected = null; commit(() => moveStudent(id, { type: 'pool' })); });

    // toolbar
    $('#generateBtn').addEventListener('click', generate);
    $('#clearSeats').addEventListener('click', () => {
      if (!state.seat.some(Boolean)) return;
      if (!confirm(t('confirmClear'))) return;
      selected = null;
      commit(() => { state.seat = state.seat.map(() => null); state.students.forEach((s) => (s.locked = false)); });
    });
    $('#printBtn').addEventListener('click', () => {
      const d = new Date().toLocaleDateString(I.lang === 'fr' ? 'fr-FR' : 'en-GB');
      $('#printHeader').innerHTML = `<h2>${esc(state.name || t('appTitle'))}</h2><p>${state.students.length} ${esc(t('students'))} · ${esc(t('score'))} ${evalCache.score} · ${esc(t('printed'))} ${d}</p>`;
      window.print();
    });

    // room
    $('#applySize').addEventListener('click', () => commit(() => resize(+$('#rowsInput').value, +$('#colsInput').value)));
    ['#rowsInput', '#colsInput'].forEach((s) => $(s).addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#applySize').click(); }));
    $$('[data-preset]').forEach((b) => b.addEventListener('click', () => commit(() => applyPreset(b.dataset.preset))));
    $('#optDiagonal').addEventListener('change', (e) => commit(() => { state.settings.diagonal = e.target.checked; }));
    $('#optFront').addEventListener('change', (e) => commit(() => { state.settings.frontPref = e.target.checked; }, { keepRun: true }));

    // class management
    $('#className').addEventListener('change', (e) => commit(() => { state.name = e.target.value.trim(); }, { keepRun: true }));
    $('#saveClass').addEventListener('click', () => {
      const name = $('#className').value.trim();
      if (!name) { toast(t('toastNeedName'), 'warn'); $('#className').focus(); return; }
      state.name = name;
      const classes = store.get(STORE_KEY, {});
      classes[name] = JSON.parse(JSON.stringify(state));
      store.set(STORE_KEY, classes);
      persist();
      render();
      $('#savedSelect').value = name;
      toast(t('toastSaved', { name }), 'ok');
    });
    $('#loadClass').addEventListener('click', () => {
      const name = $('#savedSelect').value;
      const classes = store.get(STORE_KEY, {});
      const s = sanitize(classes[name]);
      if (!s) return;
      selected = null;
      lastRun = null;
      commit(() => { state = s; });
      toast(t('toastLoaded', { name }), 'ok');
    });
    $('#deleteClass').addEventListener('click', () => {
      const name = $('#savedSelect').value;
      if (!name || !confirm(t('confirmDelete', { name }))) return;
      const classes = store.get(STORE_KEY, {});
      delete classes[name];
      store.set(STORE_KEY, classes);
      renderSaved();
      toast(t('toastDeleted'));
    });
    $('#newClass').addEventListener('click', () => {
      if (state.students.length && !confirm(t('confirmNew'))) return;
      selected = null;
      lastRun = null;
      commit(() => { state = blankState(); });
    });
    $('#exportBtn').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify({ app: 'seating-planner', version: 1, state }, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = (state.name || 'classe').replace(/[^\w\-À-ÿ ]+/g, '_') + '.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    $('#importFile').addEventListener('change', async (e) => {
      const f = e.target.files[0];
      e.target.value = '';
      if (!f) return;
      try {
        const data = JSON.parse(await f.text());
        const s = sanitize(data.state || data);
        if (!s) throw new Error('bad');
        selected = null;
        lastRun = null;
        commit(() => { state = s; });
        toast(t('toastImported'), 'ok');
      } catch { toast(t('toastBadFile'), 'bad'); }
    });

    // test class
    $('#testMix').addEventListener('input', (e) => { $('#testMixVal').textContent = e.target.value + '%'; });
    $('#fillTest').addEventListener('click', () => {
      const count = Math.max(2, Math.min(120, +$('#testCount').value || 24));
      const mix = +$('#testMix').value;
      selected = null;
      lastRun = null;
      commit(() => {
        state.students = makeClass(testLevels(count, mix));
        state.apart = [];
        state.seat = state.seat.map(() => null);
        state.bench = [];
        ensureCapacity(count);
      });
    });
    $$('[data-scenario]').forEach((b) => b.addEventListener('click', () => {
      selected = null;
      lastRun = null;
      const s = loadScenario(b.dataset.scenario);
      commit(() => { state = s; });
    }));

    // keep-apart rules
    const addApart = (a, b) => {
      if (!a || !b || a === b) { toast(t('apartSame'), 'warn'); return false; }
      if (hasApart(a, b)) { toast(t('apartExists'), 'warn'); return false; }
      commit(() => state.apart.push([a, b]));
      toast(t('apartAdded', { a: nameOf(a), b: nameOf(b) }), 'ok');
      return true;
    };
    $('#apartAdd').addEventListener('click', () => {
      if (addApart($('#apartA').value, $('#apartB').value)) { $('#apartA').value = ''; $('#apartB').value = ''; }
    });
    $('#apartList').addEventListener('click', (e) => {
      const b = e.target.closest('[data-pair]');
      if (b) commit(() => state.apart.splice(+b.dataset.pair, 1));
    });
    $('#selApart').addEventListener('change', (e) => { if (e.target.value) addApart(selected, e.target.value); });

    window.addEventListener('resize', () => requestAnimationFrame(drawConflicts));
  }

  /* ----------------------------------------------------------------- init */
  function init() {
    I.lang = store.get(LANG_KEY, null) || ((navigator.language || 'fr').toLowerCase().startsWith('fr') ? 'fr' : 'en');
    const saved = sanitize(store.get(WORK_KEY, null));
    if (saved) state = saved;
    else {
      state = loadScenario('standard');
      state.name = '';
    }
    bind();
    render();
  }
  init();
})();
