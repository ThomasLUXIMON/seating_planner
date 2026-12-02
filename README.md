# 🏫 Seating Planner: a classroom seating optimizer built with Symbolic AI

A small web app that helps a teacher build a **classroom seating plan** that keeps
disruptive students apart. It uses **Symbolic AI**: explicit rules,
**constraint satisfaction search** and a **reasoning trace** that explains every decision.

> Interface in **French and English** (FR / EN toggle, top right).
> There is nothing to install or build: open `index.html` in a browser.

---

## ✨ Features

| | |
|---|---|
| 👩‍🎓 **Students** | Add, rename, change the level (1–4) or delete a student, either inline in the list or from the selection bar. You can also paste a whole list (`Name, level`). |
| 🪑 **Room** | Choose rows × columns. **Click an empty seat to disable it** (aisle, no desk) and click it again to enable it. Quick layouts: full grid, desks of 2, desks of 3, U-shape. |
| 🔀 **Everything is movable** | Drag & drop, or click a student and then click another seat to **swap or move**. Works between seats, the *To seat* tray and the **SAS / bench**. Undo/redo with `Ctrl+Z` / `Ctrl+Y`. |
| 🔒 **Lock** | Pin a student to a seat. The optimizer works around them. |
| 🚫 **Keep apart** | Teacher rules such as "Lina and Tom must never sit together", for any two students whatever their level. Add them in the Students tab or from the selection bar. |
| 🧠 **Generate** | Builds the optimal plan and says whether it is **proven optimal**. |
| 📊 **Live score** | Recomputed after every change. Conflicts are drawn on the plan and explained in words. |
| 🔍 **Reasoning trace** | Every step of the search: assignments, dead ends, backtracks, local search. |
| 🎲 **Test class** | Choose the **number of students** and the share of disruptive students. Three demo scenarios: standard, tight room, impossible. |
| 💾 **Classes** | Save/load several classes in the browser. **Export/Import `.json`** to share a class with a colleague. |
| 🖨️ **Print / PDF** | A clean printable plan (landscape). |

---

## 📏 Scoring rules (knowledge base)

The algorithm analyses where the disruptive students sit (**level 3 🟧** and **level 4 🟥**).
The goal is a score of **0**.

| Rule | Condition | Points |
|---|---|---|
| **R1**: Catastrophe 🔴 | Two students of level 3 or 4 **touch directly** | **+100** |
| **R2**: Risky 🟠 | Two **level 4** students are **separated by a single student** | **+15** |
| **R4**: Teacher rule 🚫 | Two students the teacher wants **kept apart** touch directly (any level) | **+100** |
| **R3**: SAS 🧊 | Students on the bench are **ignored** | 0 |

* *Touching* means neighbouring seats to the left, right, front and back, and also diagonally
  when the option is on (it is on by default).
* *Separated by a single student* means the two seats are aligned with exactly one **occupied** seat between them.
  An empty seat in the middle does not count.
* A **disabled seat** (aisle) breaks both relations.

Student levels: `1` Very calm (Angel) · `2` Calm · `3` Talkative · `4` Disruptive.

---

## 🧠 The Symbolic AI behind it

### 1. Knowledge representation
* **Facts**: `student(name, level)`, `seat(row, col, active)`, `onBench(student)`, `locked(student, seat)`,
  `apart(studentA, studentB)` (teacher rules).
* **Derived relations**: computed from the room layout in `buildTopology()`:
  * `contact(a, b)`: seats *a* and *b* are neighbours
  * `gap(a, m, b)`: *a* and *b* are aligned with exactly one seat *m* between them
* **Rules**: R1 to R4 above, written as explicit if-then rules in `evaluate()`.
  Each fired rule produces a **violation record** (rule id, seats, points). This record is what the
  UI shows as the explanation ("Chloé and Emma touch directly → +100").

### 2. Reasoning and search
Seating is modelled as a **Constraint Satisfaction Problem (CSP)**:

* **Variables**: the at-risk students (levels 3 and 4) and every student named in a "keep apart" rule
* **Domains**: the free, active seats
* **Constraints**: no `contact` between two at-risk students (R1), no `contact` between two students
  that must be kept apart (R4), and, in *strict* mode, no `gap` pattern between two level-4 students (R2)

The solver (`cspPlace()` in `js/engine.js`) uses:

1. **Backtracking search** (depth-first, undoes a choice when it leads to a dead end)
2. **Forward checking**: after each placement, the neighbouring seats are removed from the domains of the
   other at-risk students and of the students it must be kept apart from. An empty domain triggers an immediate backtrack.
3. **MRV heuristic** (Minimum Remaining Values): place the most constrained student first,
   with level 4 before level 3 to break ties
4. **Least-constraining value**: try the seats with the fewest neighbours first (edges, next to an aisle)

The planner runs in phases:

| Phase | Method | Result |
|---|---|---|
| 1 | **Strict CSP** (forbid R1, R2 and R4) | If solved, **score 0, proven optimal** |
| 2 | **Relaxed CSP** (forbid R1 and R4) | No contact. Any remaining R2 penalties go to phase 3 |
| 3 | **Local search** (simulated annealing on swaps) | Minimises the score when no perfect plan exists |

If the relaxed CSP **exhausts the whole search space**, the app reports a **proof** that contact
(R1/R4) cannot be avoided with this room and class. Calm students (levels 1 and 2) then fill the remaining
seats, front rows first.

### 3. Why Symbolic AI here?
* **Explainable**: every decision can be traced back to a rule, which is shown in the score panel and in the reasoning trace.
* **No training data needed**: the teacher's expertise *is* the knowledge base.
* **Guarantees**: when the CSP succeeds, the plan is provably conflict-free. When it fails exhaustively, that is a proof too.
* **Easy to extend**: adding a teacher rule ("keep these two apart") takes effect on the next search, with no retraining.
* **Easy to modify**: changing a rule (for example ignoring diagonals) changes the behaviour immediately, with no retraining.

---

## 🚀 Run it

```bash
git clone https://github.com/<your-account>/seating-planner.git
cd seating-planner
# open index.html in your browser, or serve it:
python3 -m http.server 8000   # then go to http://localhost:8000
```

### Tests (Node ≥ 18, no dependencies)
```bash
node --test tests/*.test.js
```
The tests cover the rules (R1, R2, diagonals, aisles) and several scenarios: standard class, tight room
(9 disruptive students in 30 seats, the theoretical maximum), the impossible case (proof that contact
is unavoidable), locked students, more students than seats, and keep-apart rules (including next to a locked student).

### Put it online
* **GitHub Pages**: *Settings → Pages → Deploy from branch → `main` / root*. The site will be at
  `https://<your-account>.github.io/seating-planner/`.
* **Netlify**: *Add new site → Import from GitHub*. Leave the build command empty and set the publish directory to `/`.

---

## 🗂️ Project structure

```
index.html          UI layout
css/style.css       styles (screen + print)
js/engine.js        Symbolic AI core: knowledge base, rules, CSP solver, local search, trace
js/i18n.js          French / English texts
js/app.js           state, rendering, drag & drop, save/load, undo/redo
tests/engine.test.js  automated scenarios
```

---

## 🎬 Suggested demo (3–5 min)

1. **Class tab → Standard class**, then **Generate**. Score 0, "proven by the CSP". Walk through the reasoning trace.
2. Drag a level-4 student next to a level-3 student. The score jumps to +100, a red link appears, and the explanation names the rule (R1).
3. Add a **keep apart** rule between two calm friends, then regenerate: they are now separated, and the trace shows them as CSP variables.
4. Disable seats to make an aisle, lock a student, send one to the SAS, then regenerate.
5. **Tight room**: 9 at-risk students in 30 seats, still 0. Point out the backtracks in the trace.
6. **Impossible case**: the app proves that contact is unavoidable and local search minimises the damage.
