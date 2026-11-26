# BUPath engine

`lib/engine/` holds all requirement and planning logic as pure TypeScript.
Components only render what it returns. There is no AI here: no LLM calls and
no machine-learning libraries. Everything is counting, graph algorithms and a
small statistical model. The same input always gives the same output, and every
result carries its reason.

```
types.ts       shared types (courses, rule trees, history, preferences, plans)
terms.ts       term codes and term arithmetic
rules.ts       course matching, pattern filters, prerequisite evaluation
flow.ts        min-cost flow solver used by the audit
audit.ts       credit math and degree audit
capacity.ts    credit check: do the programs fit in the remaining terms?
offering.ts    offering prediction, calibration and backtest
timing.ts      pacing rules (year timing) and the term mix
planner.ts     semester-by-semester placement
validate.ts    schedule checks
adapters.ts    catalog scrape rows -> engine types (pure)
node/          Node-only loader for the scrape's JSON files (tests, backtest)
index.ts       re-exports everything above except node/
```

Run the tests with `npm test`. `npm run backtest` prints the offering backtest.

## Data alignment

Rule trees use the exact field names the catalog scrape writes
(`/Users/allegra/Desktop/bupath-data`, `supabase/migrations/*_catalog_schema.sql`
and `scripts/hand_drafting_spec.md`), so a tree from `rules.tree`, a program
file's `rule_tree` or a course's `prerequisites` loads unchanged. Node types:
`course`, `all_of`, `one_of`, `n_of`, `credits_from`, `pattern`, `exclusion`,
`max_from`, plus `condition` in prerequisite trees. Every node may carry
`label`, `note` and `source_url`. Term codes are the scrape's PeopleSoft `strm`
(`2268` = Fall 2026; season digit 1 spring, 5 summer 1, 6 summer 2, 8 fall).

`adapters.ts` maps the scrape's snake_case rows to engine types:
`courseFromRow` (courses), `offeringHistoryFromSections` (sections + terms),
`requirementSetFromProgram` / `requirementSetFromRow` (programs and
requirement sets, with their policies), `abroadProgramFromRow`.

## types.ts

- `Course`: code, credits, level, prerequisite and corequisite trees, HUB units,
  attributes, cross-listings, catalog years, `repeatable`.
- `RuleNode`: the rule tree union above.
- `OfferingHistory`: observed terms (with a `complete` flag) and, per course,
  the terms it ran with section counts.
- `RequirementSet`: one layer (`university`, `hub`, `college`, `major`,
  `minor`, `special`) with its tree and policies (`double_count_cap`,
  `shared_credits`, `forbidden_pairing`, ...). `consumes` says whether a course
  used here is spent for other programs (majors, minors and special programs
  consume; university, HUB and college overlay). `reuseWithinSet` lets one
  course fill several leaves (the HUB).
- `Student`: entry term, course history (`source` BU / AP / IB / transfer /
  abroad, `status` completed / in progress / failed / withdrawn, pass/fail
  grade), preferences, programs in priority order, optional 4+1 link.
- `Preferences`: load (3, 4 or overload = 5 courses), summer yes/no, AP yes/no,
  abroad terms, graduation target (4, 3.5 or 3 years), must-take and locked
  courses, offering threshold.
- `Plan`: terms with items (a course, or a placeholder such as "Free
  elective"), each with credits, the requirements it was placed for, its
  offering probability and its reason; plus flags.
- `BU_RULES`: 128 credits, 12 full time, 18 overload line, 4 credits a course,
  2 courses per summer session.

## audit.ts — credit math and audit

`buildPool(history, plan, catalog, { useAP, gradStartStrm })` lists the courses
that count: completed and in-progress history (AP/IB only when allowed; failed
and withdrawn never), plus planned items. A non-repeatable course counts once.
Plan placeholders count toward the 128 but fill no requirement.

`audit({ catalog, sets, pool, accelerated?, options? })` returns, per set and
per node, a status (`satisfied`, `in_progress`, `in_plan`, `missing`,
`unresolved`, `not_chosen`, `info`), the courses and credits applied, credits
and courses missing, credits over, and a reason.

How courses are assigned:

1. Each tree is compiled into slots (leaves that take courses) joined by `all`
   and `choice` nodes. `one_of` / `n_of` over simple leaves become one slot that
   needs n courses from the union; `credits_from` becomes a credit slot.
2. For each set, courses are assigned to slots with a min-cost flow. Each unit
   of flow is one course filling one slot, rewarded by its credits, so the
   solver finds the assignment covering the most credits (fewest unmet). This
   is optimal where a greedy pass is not: if slot A takes 111 or 112 and slot
   B only 111, it puts 112 in A. Completed courses are preferred over
   in-progress over planned.
3. Choices between structured branches (one of several sequences) are
   enumerated, and the alternative with the fewest unmet credits wins (ties:
   fewer unreadable credits, fewer missing courses, more completed courses).
   Past 256 alternatives, each oversized choice keeps its best branches scored
   alone.
4. `max_from` is a gate of capacity `max` between its courses and the slots of
   the enclosing requirement; its courses also become eligible there.
   `unit: "credit"` caps at `max / 4` courses. `exclusion` removes its courses
   from every slot of the enclosing requirement.
5. Consuming sets are solved in the order given (majors first). A
   `double_count_cap` policy caps how many courses a later set may share with an
   earlier one (a source-side gate in the flow), and an earlier set is steered
   away from courses a later capped set could also use. Without a policy,
   sharing is unlimited (`options.defaultShareCap` changes that).
6. 4+1: courses at or after the graduate start term are graduate-only and never
   count toward the bachelor's; undergraduate courses counted toward the
   graduate set pass through a `shared_credits` gate.

Reported totals:

- `under`: missing credits and courses per layer and per set, the requirement
  total (consuming sets plus college; HUB overlays them), and credits short of
  128.
- `over`: credits beyond each requirement's need, and credits past 128.
- `freeElectives`: room for free electives (128 minus what requirements take),
  credits already used as free electives, and what remains.
- `open`: every leaf still short, with its named options, filters and an
  `accepts(code)` test. The planner fills these.

Requirements written as free text in the scrape (`pattern.filter.free_text`)
cannot be checked; they come back `unresolved`, with an estimated size in
`unresolvedCredits`, rather than as missing.

## capacity.ts — credit check

`creditCheck({ catalog, student, startStrm, abroadPrograms? })`:

- needed = the largest of credits short of 128, missing requirement credits
  after double counting (plus unreadable requirements at their estimated size),
  and HUB credits missing.
- capacity = the sum over remaining terms through the graduation target: fall
  and spring at load × 4 (12, 16 or 20), abroad terms at the program's credits,
  summer sessions (2 × 4) only when summer is on.

It returns `fits` or `over_capacity`, the gap, the extra fall/spring terms that
would close it, and `alternatives` (4 courses, summer, overload, a later
target) with whether each fits, so setup can ask the student before planning.
A 4+1 graduate year is checked separately.

## offering.ts — offering prediction

`fitOfferingModel(history, { before?, catalog?, params?, calibration? })`
returns a model whose `predict(course, strm)` gives `probability` (calibrated,
what the planner uses), `rawProbability`, `confidence`, `pattern` and `reason`
("ran 4 of the last 4 falls (2022–2025) → 93%").

The model:

1. **Season-specific counts with recency weighting.** Each observed past term
   of the target season is a trial (ran or not), weighted `0.75^age` (age 0 for
   last year). Terms before a course first appears in the Bulletin are not
   counted against it. Incomplete scrape terms are skipped.
2. **Beta prior pooled by department and level.** Prior mean = the weighted
   rate of courses in the same department and level that season (falling back
   to department, then level, then all courses); prior strength κ = 1.
   Posterior mean = (κ·m + Σw·ran) / (κ + Σw).
3. **Patterns.** Every fall/spring/term, fall only, spring only, summer only,
   alternate years (scored on same-parity years only, with a neutral prior), new
   or unseen, and not in the current Bulletin (probability × 0.1).
4. **Confidence.** High with at least 2.5 weighted trials, a clear pattern and
   a probability under 15% or over 85%; medium with at least 1.2; else low.
   Predictions more than two years past the data drop a level.
5. **Calibration.** `fitCalibration` fits an isotonic (pool-adjacent-violators)
   step map from raw to observed rates; `applyCalibration` applies it.

`backtestOfferings(history, { fitThrough: "2024-2025", testYear: "2025-2026" })`
splits by time: calibration is fitted on 2024-25 (predicted from the years
before it), then the model fitted on everything through 2024-25 predicts each
2025-26 term for every course with prior history. It reports Brier scores for
the raw model, the calibrated model and the baseline "offered the same season
in each of the last two years", by season, plus a reliability table.
`formatBacktest` prints it.

### Backtest result

The schedule scrape had reached Spring 2024 when this was written, so
`npm run backtest` ran on synthetic history (400 courses with every-fall,
every-spring, both, alternate-year, summer-only, irregular, discontinued and new
behaviours, from a seeded generator in `__tests__/synthetic-history.ts`). Once
`data/schedule/` has complete 2023-24 through 2025-26 terms, the same command
runs on the real data and says so in its first line.

Offering backtest: fit through 2024-2025, test 2025-2026 (2258, 2261, 2265, 2266) — synthetic history: the schedule scrape has not produced complete 2023-24 to 2025-26 terms yet
Courses: 398; course-terms scored: 1592; calibration fitted on 2024-2025

| Predictor | Brier |
|---|---|
| Model (raw) | 0.1211 |
| Model (calibrated, used by planner) | 0.1202 |
| Baseline: same season both of the last two years | 0.1614 |

Skill vs baseline: 25.6%

| Season | n | Calibrated | Baseline |
|---|---|---|---|
| fall | 398 | 0.0919 | 0.1784 |
| spring | 398 | 0.1333 | 0.1910 |
| summer1 | 398 | 0.1233 | 0.1332 |
| summer2 | 398 | 0.1322 | 0.1432 |

Reliability (calibrated):

| Predicted | n | Mean predicted | Observed |
|---|---|---|---|
| 0.0–0.1 | 913 | 0.092 | 0.106 |
| 0.1–0.2 | 3 | 0.182 | 0.333 |
| 0.2–0.3 | 76 | 0.260 | 0.171 |
| 0.3–0.4 | 33 | 0.349 | 0.364 |
| 0.4–0.5 | 6 | 0.400 | 0.333 |
| 0.5–0.6 | 62 | 0.524 | 0.516 |
| 0.6–0.7 | 122 | 0.643 | 0.426 |
| 0.8–0.9 | 33 | 0.846 | 0.788 |
| 0.9–1.0 | 344 | 0.968 | 0.919 |

On synthetic data the raw model is already close to calibrated, so isotonic
calibration changes little; on real data it is the step that corrects any
systematic over- or under-confidence.

## planner.ts — planner

`planDegree({ catalog, student, startStrm, offering, abroadPrograms?, options? })`
returns `{ plan, audit }`.

1. **Choose.** Must-take courses first; then, layer by layer (major and
   college, minors, special programs, HUB), courses for each open requirement:
   named options and catalog courses matching its patterns, ranked by how many
   other open requirements they also fill (double counting), how likely they
   are to run, how many prerequisites they still need, and level. The audit
   is re-run after each layer, so HUB gaps account for what the major covers.
   Prerequisites and corequisites are added until closed (for a choice, the
   option needing the fewest new courses). Unreadable requirements become
   "To confirm with an advisor" placeholders.
2. **Place.** Locked courses stay where the student put them. The rest go in
   topological order (prerequisites first; must-take, then the longest
   prerequisite chains, then lower course numbers). For each course every
   term is scored, and the best-scoring term that passes the constraints wins:
   - **Constraints:** prerequisites done; room under the load and the
     18-credit line (20 with overload; 2 courses per summer session, summer
     only when allowed; abroad terms take only courses the program offers);
     enough regular terms left for the rest of its chain before the target;
     at most 3 major courses in a regular term; the timing rules below; an
     offering probability at least the threshold (default 0.5).
   - **Score:** `3 × probability − 2 × distance from the term mix`, minus
     a cost for summer, for putting minor and HUB courses in a year that
     already has many, for lateness (larger for courses with long chains
     after them), and for putting an upper-level course in the same term as,
     or before, a lower-level course in its department.
   - **Relaxing:** when no term passes, constraints are dropped one at a
     time in this order: chain slack, the major cap (`MAJOR_CAP_RELAXED`),
     timing (`TIMING_RELAXED`), then the threshold
     (`LOW_OFFERING_PROBABILITY`). Before relaxing, a swap with a course
     that can move to another fitting term is tried, re-flowing that
     course's dependents. If nothing fits, a term past the target opens
     (`PAST_TARGET`). Graduate-set courses of a 4+1 go in the linked
     graduate year.
3. **Fill.** Abroad terms get a coursework placeholder for the program's
   credits; free electives fill terms toward 128, each in the term with the
   fewest elective-or-minor courses (then the fewest courses, then the
   earliest), so they spread out instead of piling up at the end; every fall
   and spring term up to graduation is topped up to full time.

Every item's `reason` says why it is there and why that term, for example
"Fills Core: CAS CS 210 (BA in Computer Science); after CAS CS 112 (Fall 2026);
ran 4 of the last 4 springs (2023–2026) → 93%; term mix: 2nd major course in
Spring 2027 (aim 2 major, 1 college/HUB, 1 elective or minor, at most 3
major)". Courses under a timing rule add it too ("timing: first-year writing
seminar in year 1"), and same-department ordering is named ("lower-level
courses before upper-level ones in the same department: after CAS CS 112").

## timing.ts — pacing and term mix

Year of study counts from the entry term; summer closes the academic year, so
entering Fall 2026, Fall 2026 through Summer 2027 are year 1. The final year is
the year of the target graduation term.

**Timing table** (`DEFAULT_TIMING`, replaceable with `options.timing`). Each
row matches courses by code, pattern filter or title, can be limited to
schools, and names the validator issue it raises:

| Rule | Courses | When | Issue |
|---|---|---|---|
| first-year writing | CAS WR 111/112/120, any FYW course | year 1 | `FIRST_YEAR_WRITING_LATE` (error) |
| first-year experience | FY 101 | the first fall | `FIRST_YEAR_EXPERIENCE_NOT_FIRST_FALL` (warning) |
| second-year writing | CAS WR 150–159 | year 2 | `SECOND_YEAR_WRITING_OFF_YEAR` (warning) |
| language sequence | World Languages 1xx–2xx (LF, LS, LG, …) | consecutive fall/spring terms | `LANGUAGE_SEQUENCE_GAP` (warning) |
| capstone | titles with capstone, thesis, senior seminar/project/design/portfolio | final year | `CAPSTONE_BEFORE_FINAL_YEAR` (warning) |
| level order | same school and department | lower level first | `LEVEL_ORDER` (info) |

Rules whose window is already behind the student (a junior with WR 120 still
to take) give way rather than block the plan.

**From the Bulletin.** `timingFromBulletin(sets, catalog)` reads requirement
labels and notes, and course descriptions, for a timing word ("typically",
"normally", "usually taken in", …) next to a year ("first year", "sophomore
year", "senior year"). Each hit becomes a `year_window` row raising
`BULLETIN_TIMING`, quoting the sentence.

**Term mix** (`DEFAULT_MIX`, replaceable with `options.mix`; `bySchool` holds
per-school rows). Each course counts as major, college/HUB, or elective/minor,
from what the audit uses it for (courses taken only as prerequisites count as
what they unlock):

| Courses per term | Major | College/HUB | Elective or minor | Most major |
|---|---|---|---|---|
| 3 | 2 | 1 | 0 | 3 |
| 4 | 2 | 1 | 1 | 3 |
| 5 (overload) | 3 | 1 | 1 | 3 |

## validate.ts — schedule checks

`validatePlan({ catalog, student, plan, offering?, abroadPrograms?, threshold? })`
lists every issue, sorted errors first, each with `code`, `severity`, `courses`,
term, and `reason`:

| Code | Severity | Meaning |
|---|---|---|
| `PREREQ_ORDER` | error | a prerequisite is planned in the same term or after the course |
| `PREREQ_UNMET` | error | a prerequisite is not met and not planned |
| `PREREQ_NEEDS_CHECK` | info | consent, placement or other conditions BUPath cannot check |
| `COREQ_TERM` | error | a corequisite is planned in a later term |
| `COREQ_UNMET` | warning | a corequisite is not in the plan |
| `DUPLICATE_COURSE` | error | a non-repeatable course (or its cross-listing) twice |
| `TERM_UNDER_FULL_TIME` | warning | a fall or spring term under 12 credits |
| `TERM_OVERLOAD` | error / warning | over 18 credits (warning when overload is on) |
| `UNLIKELY_OFFERED` | warning | offering probability under the threshold |
| `ABROAD_NOT_OFFERED` | error / warning | the abroad program does not offer the course (warning when its list is unknown) |
| `MAX_FROM_EXCEEDED` | error | more courses planned toward a requirement than its `max_from` allows |
| `EXCLUSION_VIOLATION` | error | a course planned toward a requirement that excludes it |
| `FORBIDDEN_PAIRING` | error | two programs that cannot be combined |
| `GRADUATION_LATE` | warning | the last bachelor's term is after the target |
| `SHARED_CREDITS_EXCEEDED` | error | 4+1 undergraduate credits toward the graduate set past the limit |
| `TOTAL_CREDITS_UNDER` | error | the plan reaches fewer than 128 credits |
| `REQUIREMENT_UNPLANNED` | error | a requirement still missing after the plan |
| `REQUIREMENT_NEEDS_REVIEW` | info | a requirement BUPath cannot read yet |
| `FIRST_YEAR_WRITING_LATE` | error | the first-year writing seminar after year 1 |
| `FIRST_YEAR_EXPERIENCE_NOT_FIRST_FALL` | warning | FY 101 outside the first fall |
| `SECOND_YEAR_WRITING_OFF_YEAR` | warning | WR 15x outside year 2 |
| `LANGUAGE_SEQUENCE_GAP` | warning | a fall or spring term skipped inside a language sequence |
| `CAPSTONE_BEFORE_FINAL_YEAR` | warning | a capstone, thesis or senior seminar before the final year |
| `BULLETIN_TIMING` | warning | a course outside the year its Bulletin text gives |
| `LEVEL_ORDER` | info | an upper-level course before a lower-level one in its department |
| `MAJOR_CAP_EXCEEDED` | warning | more than 3 major courses in one term |
| `TERM_MIX_OFF` | info | a term 3 or more courses away from the usual mix |

## Open points

- The term mix is one table for every school today; per-school rows (for
  example Questrom or ENG terms that run heavier in the major) go in
  `DEFAULT_MIX.bySchool` once the numbers are settled.

- Sharing between two consuming programs is unlimited unless a
  `double_count_cap` policy says otherwise; a school-wide default can be set
  with `defaultShareCap`.
- Credit-unit `max_from` caps and credit slots are counted in 4-credit courses;
  variable-credit courses are topped up after the flow.
- Consuming sets are solved in priority order, so the assignment is optimal
  within each set and steered (not jointly optimal) across capped sets.
- The university layer (128 credits) is the `BU_RULES` constant; university and
  HUB requirement sets come from the scrape when it produces them.
