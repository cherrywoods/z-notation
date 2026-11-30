# Z Tutorial — design notes

Interactive tutorial website for the Z specification language, used in the
Software Engineering lecture (Uni Konstanz). Static site (Vite + Svelte 5 + TypeScript),
hosted on GitHub Pages (workflow in `.github/workflows/deploy.yml`, hash routing,
`base: './'`).

Reference for notation and style: the lecture slides. Notation follows Spivey-style Z
as on the slides, unicode only.

## Experience

* **Start page**: large centred title "Z Specification Language". Below it, a ring of
  bubbles: 10 target systems (from `templates/*.json`, simplest first: Bike Rental leads) + 1 "own topic" bubble with a
  text field, all on the same circle. Bubbles grow clearly on hover. When a topic is
  selected, an arrow appears bottom-right to start. White background, black text,
  very little text.
  *Phones*: a horizontal snap carousel instead of the ring: the centred bubble is large
  and selected, its neighbours peek in partially from left and right (smaller, faded);
  swipe or tap a neighbour to move it to the centre. Must feel native and obvious.
* **Hidden presenter mode** (for the projector): the only switch is a very faint QR icon
  in a corner of the start page (no key, no URL; an old `#/present` link just opens the
  start page). While on, every page shows a footer with a QR code and the page URL
  (origin + path, no hash) so students can join late, and the Z text is larger. The
  footer's QR code opens a big QR view (`Esc` closes it); ✕ in the footer switches
  presenter mode off. Remembered in localStorage.
* **Tutorial**: a sequence of views: **System → Types → State → Operations (one view per
  operation) → Init (if the system has one) → Specification**. Main motion: big arrows bottom-right
  (next) / bottom-left (back). A de-emphasised step row at the top (`Types · State ·
  ViewPrescriptions Ξ · Prescribe Δ · + · Spec`) allows jumping; `+` adds an
  operation. Every topic starts with two operations: one query (Ξ) and one update (Δ).
* **Layout**: editor on the left, a side panel on the right with **Example** (top) and
  **Inference** (below). On phones the panel moves below the editor.
* **Example panel** ("testing the spec"): shows a concrete example in Z set notation
  as on the lecture slides (`onLoan = {Dune, Emma, Hamlet}`, `borrower = {Dune ↦ Ada, …}`).
  Types: the example carriers of the given sets. State: a random state satisfying the
  invariant (+ ✓/✗ per predicate). Operation: before-state, inputs, after-state, outputs;
  after-state/outputs are *solved* from the predicates; changes highlighted; values that
  the spec does not determine are flagged. Regenerate button. Secondary: "show a blocked
  case" (precondition false). Editing example values: later stage.
* **Inference panel**: facts implied by the spec, with derivation steps shown by
  default, in the style of the lecture slides (equational chain with `[invariant after]`,
  `[spec of Lend]`, `[fact about dom]` justifications). Conservative: only sound
  rules, never "probably". The same engine marks *redundant* predicates in the editor
  (dotted blue underline; tooltip shows the derivation).
* **Explainers**: hovering a Z symbol (in editors and in rendered Z) shows a small card
  with its definition from sets (↔, ⇸, →, ℙ, dom, ran, …) or an intuitive explanation
  (Δ, Ξ, ′, ?, !). Cursor `help` (question mark). Click pins/expands the card.
  Δ/Ξ explainers are instantiated with the current state schema (e.g. ΞLibrary =
  ΔLibrary + onLoan′ = onLoan, borrower′ = borrower). Touch: tap.
* **Symbol library**: palette of common symbols (main row + "more"). Inserting e.g. ⇸
  inserts `X ⇸ Y` with X and Y as highlighted tab-stop fields.
* **Typing**: ASCII shortcuts are auto-replaced (only ASCII, no LaTeX names):
  `->` →, `-|>` ⇸, `<->` ↔, `|->` ↦, `PP` ℙ, `NN` ℕ, `ZZ` ℤ, `QQ` ℚ, `RR` ℝ, `/\` ∧, `\/` ∨, `=>` ⇒,
  `<=>` ⇔, `<=` ≤, `>=` ≥, `/=` ≠, `<:` ⊆, `{}` ∅, `'` ′, `@` ., `~` ¬, words `in`,
  `notin`, `union`, `inter`, `forall`, `exists`, `Delta…`/`Xi…`. Table in
  `src/lib/z/symbols.ts`. Ctrl+Z undoes a replacement.
* **Colours**: GitHub "Light Colorblind" syntax palette (tokens in `src/app.css`):
  type blue, relation purple, set navy, schema orange, decoration brown; logic and
  names plain black. Z text upright (no italics). The Z content is black on white; all
  interface chrome (header, controls, panels, help cards) uses the slightly grey
  `--ui-*` tokens so it recedes behind the content.
* **Text**: as little as possible; whatever stays must read like a human wrote it for
  a student who knows the lecture slides.
* **Spec view + PDF**: final view with the whole spec typeset (given sets, schema boxes);
  "Save as PDF" uses `window.print()` with print CSS.
* **Own topic**: blank skeleton titled with the topic; default given sets available
  (NAME, DATE, …); empty Ξ and Δ operation tabs. The state schema is named after the
  title (Parking Garage → ParkingGarage); renaming the topic on the start page keeps the
  spec, and the state name follows unless the student renamed it.
* **Example values**: given sets from templates have value pools; unknown given sets get
  `lowercase name + 1, 2, 3` (TRAIN → train1, train2, …).
* **Persistence**: per-topic autosave in localStorage + reset. A topic is saved only once
  something changed (an own topic named on the start page counts; one opened by a link
  does not). If storage is blocked or full, the work stays for the session.

## Z language scope (agreed with the lecturer)

In: given sets `[A, B]`; schema boxes (name in the top rule, declarations above the
line, predicates below, one per line = conjunction); ℙ; ↔, ⇸, → (no injections/
surjections); ↦; dom, ran; function application `f(x)` (also
juxtaposition `f x`); ∈ ∉ ⊆ ⊂ ∪ ∩ ∖ ∅ #; set display `{a, b}`; set comprehension
`{x ∈ S | P}` (+ optional `. e`); tuples, ×; ℕ ℕ₁ ℤ ℚ ℝ, decimal literals (`36.5`),
`+ - * / div mod` (`div`, `mod`, `..` need whole numbers), `< ≤ > ≥`; `= ≠`; `∧ ∨ ¬ ⇒ ⇔`; `∀ x ∈ S; y ∈ T | P . Q`, `∃ x ∈ S . P` (a plain period instead of •; `•`, `@` and `x : S` are still accepted); Δ/Ξ (structured
import); decorations ′ ? !; optional Init schema (first declaration line is the state
schema name, predicates on the unprimed state, as on the lecture slides; `State′` with primed
predicates is accepted too).

Out: free types `::=`, abbreviations `==`, axiomatic definitions, general schema
inclusion, schema calculus (∧/∨ of schemas, total operations with reports), sequences,
⤔ ↣ ↠ ⤖, relational image ⦇⦈, ⊕ ⩤ ◁ ▷ ⩥, θ, pre.

Numbers: ℕ₁ ⊆ ℕ ⊆ ℤ ⊆ ℚ ⊆ ℝ share one type (as in ISO Z), so `x : ℝ` and `n : ℕ` can be
compared and added. Values are exact fractions (`values.ts`): 0.1 + 0.2 = 0.3, 1 / 3
prints as `1/3`, a finite decimal as `2.5`. There are no irrational values (no √, π), so
ℚ and ℝ contain the same computed values. Quantifiers over ℚ / ℝ try the window's whole
numbers and halves plus fractions of the spec (bounded verdicts). The prover treats ℤ as
"every number" only while nothing in scope is declared with ℚ / ℝ and the term has no `/`
or decimal.

## Architecture

```
src/
  main.ts, App.svelte, app.css        entry, routing, global tokens
  lib/z/        Z engine (pure TS, no DOM)
    symbols.ts    symbol table (unicode, ASCII shortcuts, category, snippet, explainer id)
    lexer.ts      tokens + highlight spans          (done)
    ast.ts        AST (Term, Decl, SchemaAst)       (done)
    parser.ts     text → AST + syntax diagnostics
    print.ts      AST → unicode text (minimal parentheses)
    types.ts      Z types; typecheck.ts: type checker + scope diagnostics
    values.ts     runtime values (atoms, ints, tuples, finite sets), printing
    eval.ts       evaluator (finite domains; undefined application is an error value)
    generate.ts   example search (state, init, operations)
    infer.ts      rule-based inference + redundancy (derivations as on the lecture slides)
    index.ts      public API: analyseSpec(spec) → diagnostics, typed AST, env
    testing/      test fixture (library.ts: a small library spec)
  lib/spec/
    model.ts      SpecDoc / SchemaDoc / ZDiagnostic / Derivation   (done)
    topics.ts     loads templates/*.json → topic list + SpecDoc
    store.svelte.ts  reactive spec state, persistence
  lib/editor/     CodeMirror 6 setup (highlighting, auto-replace, snippets, hover, lint)
  lib/content/    explainers.ts, defaultTypes.ts
  ui/
    start/        start page: ring, carousel, own-topic bubble
    shell/        tutorial layout, step row, arrows, router glue
    present/      presenter mode (QR footer, big QR view)
    steps/        Types / State / Operation / Spec views
    editor/       SchemaBox, ZEditor, SymbolLibrary
    panels/       ExamplePanel, InferencePanel
    explain/      ExplainerCard + mini diagrams
templates/      one JSON file per target system (tutorial format below)
```

### Template format (`templates/<id>.json`)

```jsonc
{
  "id": "medication",                     // = file name without .json
  "revision": 1,                          // optional (default 1); bump it when old saves no longer fit, see below
  "title": "Medication Prescribing",
  "short": "Medication Prescribing",      // optional (default: title); bubble label and
                                          // tutorial header, ≤ ~26 characters (wraps to two lines)
  "icon": "pill",                         // lucide icon name (kebab-case)
  "blurb": "Never prescribe a drug a patient is allergic to.",  // ≤ 70 chars
  "description": "…",                     // 1–3 sentences
  "requirements": [{ "id": "R1", "text": "…" }],
  "givenSets": [{ "name": "PATIENT", "values": ["Ana", "Ben", …], "comment": "…" }],
  "state": Schema,
  "init": Schema | null,
  "operations": [Schema /* kind "query" (Ξ) */, Schema /* kind "update" (Δ) */],
  "extraOperations": [Schema]             // optional, reference only (not shown)
}
// Schema:
{ "name": "Ward", "kind": "query" | "update" /* operations only */,
  "prompt": "…" /* optional; default: texts of requirements of hidden lines */,
  "declarations": [Line], "predicates": [Line] }
// Line:
{ "text": "patients : ℙ PATIENT", "requirements": ["R1"], "comment": "…",
  "hidden": true /* not pre-filled: the student writes it; its requirement is the prompt */ }
```

Operation declarations start with the `ΔState` / `ΞState` line; Init's first declaration
is the state schema name.

`revision`: bump it when a change makes old saves misleading (a renamed given set or
variable, so goals and examples no longer fit; e.g. Bank Accounts, CUSTOMER → PERSON).
Saves record the revision; on load, a save with an older (or no) revision is moved to
`ztut:v2:<id>:old` (`:old2` for a revision-2 save, …) and the topic starts fresh. Other
topics' saves are not touched.

## Conventions

* Svelte 5 runes, TypeScript strict. No new npm dependencies without need.
* All colours/fonts via tokens in `src/app.css`. Mostly white/black; colour = Z symbols.
* Very little UI text, English.
* Diagnostics use `ZDiagnostic` (model.ts) with offsets relative to the section text.
* Tests: vitest, files `src/**/*.test.ts` (`npm test`).

## Step goals (lecturer request, 2026-11-17)

The schema boxes show only generic prompts (State: "Add state variables" / "Add
invariants"; operations: "Import the state", "Add inputs and outputs" / "Add
preconditions", "Add postconditions"; Init: "Import the state" / "Add initial values").
The system-specific guidance is a short list of **goals** below the step's top prompt.
Each goal has a status mark that updates automatically. Goals are checked
**independently of names** (variables and given sets).

Marks (`src/ui/views/GoalList.svelte`):

* green check: the step's own lines say it;
* blue check: not written in this step, but it follows (from the invariant or the frame
  convention);
* hollow check: it held in every example tried, but it isn't proven;
* grey ring: not yet.

Hovering (after the usual help delay) or clicking shows why: the derivation, the
examples note, or a small counterexample. Every open goal also says "This goal
recognition is not perfect :) Your solution might be just fine." (lecturer's wording).
Below that, once the card has stayed open a little longer (1.6 s), comes the goal's
**hint**; a hint seen once shows at once when that card opens again. Hints are written
for a student stuck on exactly this goal at this step, who knows the requirements and the
lecture slides but nothing about the checker: they name the likely reason it's still open
(e.g. a query's "Don't change anything": import the state with Ξ), use the domain's words
rather than the reference's variable names, and nudge rather than give the line. Where a
hint says the invariant already takes care of something, `goals.test.ts` ("what the hints
promise") checks it. The automatic goals' hints are in `src/lib/content/goalHints.ts`;
their counterexamples are introduced as what they are (a state the requirements allow
but the spec doesn't; a case where the operation should run but is blocked).

Template format (`templates/<id>.json`, top level):

```jsonc
"goals": {
  "types": [
    {
      "text": "A type for patients",
      "check": { "given": "PATIENT" },
      "hint": "Patients need a given set of their own. Click +PATIENT, or type a name between the brackets."
    }
  ],
  "state": [
    { "text": "Which patients are on the ward", "check": { "var": "patients" } },
    { "text": "Nobody gets a drug they are allergic to", "check": { "holds": "prescribed ∩ allergic = ∅" } }
  ],
  "init": [{ "text": "The ward starts empty", "check": { "holds": "patients = ∅" } }],
  "ops": {
    "Prescribe": [
      { "text": "Take a patient and a drug as inputs", "check": { "var": ["p?", "drug?"] } },
      { "text": "Add the drug to the patient's prescriptions", "check": { "holds": "prescribed′ = prescribed ∪ {p? ↦ drug?}" } },
      { "text": "Leave allergies and patients unchanged", "check": { "holds": "allergic′ = allergic ∧ patients′ = patients" } }
    ]
  }
}
```

Every goal needs a `hint` (`templates.test.ts` checks it); Z goes between backticks.
Checks are written with the names of the template's reference spec (its full, hidden
lines). The checker is `src/lib/z/goals.ts`; it runs in a Web Worker
(`src/lib/spec/goals.worker.ts`). Semantics:

* **Matching.** Given sets are matched to the student's by how they are used (all
  bijections are tried, similar names first). Reference variables are matched to
  student variables by type, through an encoding where needed: identical types, other
  encodings (e.g. `X ⇸ ℙ Y` for `X ↔ Y`), inverse relations (`Y ↔ X`, also for one
  type), and negated numbers (`limit = -overdraft`). A reference variable may stay
  unmatched. The state matching is chosen by the State goals alone (ties: name
  similarity, then the simpler encoding); operations only choose their inputs and
  outputs. If an encoding doesn't guarantee the reference declaration (a relation for
  a ⇸), the declaration is checked against the student's examples.
* `given`: a given set is matched to the reference one.
* `var`: the reference variable(s) are matched, and the student's declaration admits
  the reference's valid values (`PATIENT ⇸ DRUG` can't hold two allergies of one
  patient). If another goal of the step states the missing property (e.g. "An
  aircraft is cleared for at most one runway"), only that goal fails.
* `holds`: proof first (the inference engine, from the step's lines, the invariant and
  the frame convention; goals in another encoding, e.g. a function to sets or the inverse
  relation, go through `infer/goalProof.ts`: comprehension membership unfolded, ∀ goals and
  whole-set statements shown for an arbitrary element, the ∀ invariants used at the names
  in play, case splits at the point an operation changes a function, linear arithmetic
  on whole numbers; all steps sound, work-bounded so results are the same everywhere);
  else a counterexample (sampled examples, then a targeted
  search); else achieved on examples (hollow mark). Searches count work, not
  milliseconds (`gen/clock.ts`), so verdicts are the same on every machine.
  "Unchanged" goals leave out reference variables the student has no counterpart for.
* **Automatic goals**, appended after the template's goals, catch specs that are
  stricter than the requirements: State "Allows every state the requirements allow"
  (every valid reference state satisfies the student's invariant) and, per operation,
  "Runs whenever it should" (wherever the reference operation applies, the student's
  does too).
* The matching also gives an **example binding** (`exampleBinding`): renamed given sets
  get the template's value pools, and matched variables its fixed data (an inverse
  reads the table the other way round).

Tests: `goals.variants.test.ts` checks correct solutions written differently
(`src/lib/z/testing/variants.ts`) get every goal, proved; the few known exceptions are
listed there with their reason. `goals.soundness.test.ts` evaluates every proved goal of
the references, the variants and their one-line-removed mutants on generated examples,
so an unsound proof rule shows up as a failure.

Deliberately not checked: alternative models that change the data (a separate `stock`
set in Blood Transfusion, total functions in Bank); declarations with state variables
(`t? : dom at`) are rejected with a rewrite hint.
