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
requirements.ts program choices -> ordered requirement sets, with combination rules
validate-input.ts checks on what students enter, before the audit runs
flow.ts        min-cost flow solver used by the audit
audit.ts       credit math and degree audit
capacity.ts    credit check: do the programs fit in the remaining terms?
offering.ts    offering prediction, calibration and backtest
timing.ts      pacing rules (year timing) and the term mix
cgs.ts         College of General Studies: core calendar, core picks, graduation target
planner.ts     semester-by-semester placement
validate.ts    schedule checks
adapters.ts    catalog scrape rows -> engine types (pure)
catalog-index.ts  indexed catalog lookups (department, school, HUB unit)
offering-table.ts precomputed offering predictions for a planning horizon
service.ts     one function per API operation, plain JSON in and out
transcript/    reader for BU unofficial transcripts (PDF, HTML, text)
node/          Node-only loading: scrape JSON or local Supabase, cached per process
server/        server-only entry used by the route handler and Server Components
index.ts       re-exports the pure modules (not node/, server/ or service.ts)
```

The HTTP surface is `app/api/engine/[op]/route.ts`; see "Backend API" below.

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
A prerequisite that names a course BU no longer lists (LF 303 in LF 350's "one
of LF 303, 307, 308 …") reads as the courses still listed, at any depth of the
tree (`listedOnly`).

`adapters.ts` maps the scrape's snake_case rows to engine types:
`courseFromRow` (courses), `offeringHistoryFromSections` (sections + terms),
`requirementSetFromProgram` / `requirementSetFromRow` (programs and
requirement sets, with their policies), `abroadProgramFromRow` (a program's
course list, credit load, areas of study and place). `addAbroadCourses` adds to
the catalog each course only a program lists, with the page's title, credits,
Hub units and prerequisites (`abroadOnly`), cross-listed with the codes listed
beside it ("CAS HI 254/IR 306"). `fillCatalogGaps` marks a course repeatable when a program lists it for
several terms or for more credits than one term carries, and reads a class
standing ("Restricted to Juniors and Seniors") from a prerequisite that did not
parse. A prerequisite the Bulletin lists only for graduate students
("Graduate Prerequisites: (WEDSE 706)" on WED SE 515) leaves an undergraduate
with none, and a prerequisite under a school's former code (SED ED 410) points
to the course under its current one (WED ED 410) when the catalog lists that
one later. A schedule variant such as CAS BI 315S stands in for its home course
only where a requirement names it. `fillCatalogGaps` also links each lettered
code (S for a summer section, E for an abroad one) to its home course when the
catalog has one: the variant gets `variantOf` and the home course gets
`variants`, each with the seasons it ran and whether it runs abroad. Search
lists a variant under its home course and adds its seasons to the home
course's season filter. An E code (abroad) has a home course only when that
course ran at BU in the United States: a section on a U.S. campus outside
Extension, with students enrolled and meeting days set.

Language courses past the fourth semester (CAS LF 458, a course taught in
French that names no French course) take the language's fourth-semester course
(LF 212) beside their other prerequisites, and an upper-level language course a
program abroad lists with no prerequisite (LF 300 in Paris) takes it too.
Courses taught in English (literature in translation) keep their own
prerequisites. A course that lists no prerequisite at all takes the
fourth-semester course only when it is taught in the language or, from the 300
level, its title reads as language study ("Japanese through Food Culture",
"Advanced Arabic"): a culture course such as LC 261 Chinese Religion or LJ 460
on Haruki Murakami is open without the language.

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
and withdrawn never), plus planned items. A non-repeatable course counts once;
a code the catalog lacks (transfer or exam credit with no BU equivalent) counts
each time it appears. Plan placeholders count toward the 128 but fill no requirement.
Transfer courses never fill the Hub, even with a BU equivalent, as the Bulletin
says; AP and IB exams do.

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
   in-progress over planned. On a tie, a slot that names fewer courses takes
   the course first, so a required course goes to its own line before a list
   that also names it. A course planned in an abroad term fills a slot ahead
   of one planned at BU, so the term's courses count where they can.
3. Choices between structured branches (one of several sequences) are
   enumerated, and the alternative with the fewest unmet credits wins (ties:
   fewer unreadable credits, fewer missing courses, more completed courses).
   Past 256 alternatives, each oversized choice keeps its best branches scored
   alone, and each option of a later choice still joins the first way listed so
   far, so a Chemistry plan meets General Chemistry with CH 109 and CH 110 beside
   its many ways to take the labs.
   Between options still equally open, the planner's `openCost` (how rarely a
   course runs, and in how few sections) breaks the tie: General Chemistry with
   CH 109 and CH 110 over CH 111 and CH 112, which have not run lately, and the
   language requirement in a language that runs many sections over an exam score
   no plan can take.
   An option that names a course missing from the newest course list steps
   aside while enough options remain, unless the student has taken it: CH 112
   last appears in 2025-26, so "CH 109, CH 112" gives way to "CH 109, CH 110".
   An option naming only unlisted courses steps aside first. The planner passes
   `retired`, which keeps a course BU still runs at a fair chance (OTP MS 501,
   which the 2026-27 list leaves out).
4. `max_from` is a gate of capacity `max` between its courses and the slots of
   the enclosing requirement; its courses also become eligible there.
   `unit: "credit"` caps at `max / 4` courses. `exclusion` removes its courses
   from every slot of the enclosing requirement.
5. Consuming sets are solved in the order given (majors first). A
   `double_count_cap` policy caps how many courses a later set may share with an
   earlier one (a source-side gate in the flow), and an earlier set is steered
   away from courses a later capped set could also use. When the cap is 0
   (honors "in addition to the major requirements"), a course the later set
   names and the earlier set only fits by pattern stays with the later set, so
   an honors thesis is kept for honors. Without a policy,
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
   counted against it. Incomplete scrape terms are skipped, along with a term
   where a department's or a course's sections are missing from the scrape;
   a term where the course itself ran still counts as a run.
2. **Beta prior pooled by department and level.** Prior mean = the weighted
   rate of courses in the same department and level that season (falling back
   to department, then level, then all courses); prior strength κ = 1.
   Posterior mean = (κ·m + Σw·ran) / (κ + Σw).
3. **Patterns.** Every fall/spring/term, fall only, spring only, summer only,
   alternate years (scored on same-parity years only, with a neutral prior), new
   or unseen, and not in the current Bulletin (probability × 0.1). A course a
   current program names (`FitOptions.programNamed`) keeps its odds when its
   Bulletin page is missing, since the program still lists it.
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
   "To confirm with an advisor" placeholders; an unreadable check on courses
   counted elsewhere ("one premodern history course") adds none.
   - **HUB** units are filled as a set (`hubCover`): a search for the fewest
     courses that cover every open unit, since a course counts toward each
     unit it carries. Ties go to `hubPref`: offered often, no prerequisites to
     add, in a department the student's own programs name, intro level, and
     no Bulletin timing rule of its own (a majors' workshop or a capstone).
     Language courses come only in a language the student already takes.
     Each pick costs 1 plus the prerequisites it still needs, so the search
     weighs PH 100 and EN 120 against BI 116 with CH 101 by courses taken.
   - A requirement option's prerequisite chain costs 3 a course when an open
     requirement of the student's own also takes that course, else 12.
   - A prerequisite with options takes the one the student's major, minor or
     college names, and a heritage speakers' language course ("for students
     who speak Mandarin") gives way to the standard track. Integrated Science
     Experience courses go only to students already in it.
   - Options of one prerequisite in one department and level are one course
     for a plan (`alternativesIn`): with CH 102 taken, CH 116 stays out, and
     with CH 109 placed, CH 101 does too. A course that leads to the other
     (CH 101 to CH 102) stays apart, and so do the courses of a long list (LG
     350's "one of LG 305, 307, 308 ..."), each of which counts on its own. A
     requirement that names a course still takes it.
   - Where too few of a list's courses run at least half the time, those that
     do come first and the rest fill what is left.
   - A language pick keeps the rest of that requirement in the same language,
     and a Hub or free-elective slot takes a language course only in a language
     the student already studies.
   - A course missing from the newest course list counts as retired, unless the
     student has taken it or BU still runs it at a fair chance, and stays out of
     choices and open slots.
   - A course in a numbered sequence (`sequenceStep`: ASL 1 to 6 as WED DE 381
     to DE 386, each after the one numbered just before it) skips the
     upper-level-later rule, so it runs one a term from the first year.
   - A requirement option's odds (`termProb`) count the terms it can reach:
     those its timing rules allow, those its prerequisite chain reaches from
     what the student has taken (LC 420 after LC 111 through LC 311 and a
     second 300-level course). A term abroad counts for none of them: LF 478's
     spring in Arezzo leaves it out of a French plan.
   - A requirement pick placed below a fair chance (`lowOddsPicks`) gives way:
     the planner plans again without it, and keeps the new plan when it
     finishes no later, with no more errors, no more courses off their timing
     rules, and fewer such picks or picks off their timing rules (with as
     many, the plan that finishes earlier or whose courses sit nearer a fair
     chance in all). A course that took a skipped pick's place at low odds too
     gives way with it, and so does a pick that meets a low-odds course's
     prerequisite too late for its good term (`blockPicks`).
     A requirement pick in a term past the target (`latePicks`) gives way
     the same way: Physics with Army ROTC and a gap semester trades the
     track ending in PY 452, which follows the senior spring's PY 451, for
     one that finishes in the terms the plan has, and Human Physiology trades
     HS 375, a fall course after the senior fall's BI 315, for HS 438 in that
     fall. A pick gives way when its prerequisite sits in or after the last
     term by the target that runs it well and a term by the target has room
     for another option; a plan past the target on credits keeps its options.
     A pick that gives way takes its cross-listings with it (AA 297, HI 297
     and WS 297 are one course), and the audit prices it as a course that
     rarely runs (`openCost`), so a choice of options takes another one: BI
     513, a fall lab that needs senior standing, gives way to CH 524 in a
     spring for a Biochemistry student in Army ROTC with a gap semester. When
     a course's one good term is full (a fall of fall-only Chinese courses,
     where the fall-only capstone XL 479 belongs), the picks filling that term
     (`crowdPicks`) give way one at a time, then together, and last the
     choices plan again with that term left out of their odds
     (`crowdTerms`), so the lists pick courses that run in other terms.
   - A cap inside a list (`max_from`, "at most one from outside MO") limits
     the picks made under it (`OpenSlot.capFor`).
   - A pattern with too few courses below 500 also takes 500-level ones.
   - A numbered CGS core course (103, 104, 201, 202) is picked only as part
     of the student's own core.
   - In the audit, a choice of single courses inside a list ("LC 212 or LC
     216" among two courses) counts at most once toward the list.
2. **Place.** Locked courses stay where the student put them. The rest go in
   topological order (prerequisites first; must-take, then the longest
   prerequisite chains, then lower course numbers). A course due before a
   term abroad, or before a course that is, comes ahead of the rest in the
   order it is due. For each course every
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
     the threshold down to a fair chance (0.3) with timing kept, timing
     (`TIMING_RELAXED`), then the threshold
     (`LOW_OFFERING_PROBABILITY`). Before relaxing, a swap with a course
     that can move to another fitting term is tried (a course with a Bulletin
     timing rule may displace one with none), re-flowing that
     course's dependents; CGS core courses stay in their terms. If nothing
     fits, a term past the target opens (`PAST_TARGET`). Graduate-set
     courses of a 4+1 go in the linked graduate year.
   - **Topological order** places HUB and elective picks with a prerequisite
     after the major's chains unless a major course needs them.
   - **Repair.** Once everything is placed, each course in an added term
     tries a regular term again, moving up to four other courses along a
     chain to make room (every move keeps prerequisites, corequisites, timing
     and the offering threshold, and parts of one course stay in order, part 1
     before part 2). A course with corequisites comes back too, to a term where
     they come with it or before it (a practicum beside its methods course). A
     course that rarely runs anywhere comes back to a term about as likely as
     its added one, and a course moved aside to make room may land in a term
     at its own odds. When one course moved aside leaves too little room for a
     larger one (an 8-credit practicum), two move together. An added term
     left empty goes away with its notes.
   - **Repeats.** A course a program lists for several terms, or for more
     credits than one term carries ("3 units of CFA DA 400"), takes its next
     copy in a term with room, moving one course out of a full term if it
     must, and in an added term when the plan has no room left. A term abroad
     holds its copy when the program gives music majors their lessons and
     ensembles (`musicLessons`, the Royal College of Music in London).
   - **Odds trades.** Two courses below the threshold in different terms
     trade places when both gain together (by more than 0.15) and every rule
     still holds; the likeliest partner goes first, then the next. A course
     inside the target stays inside it, here and when a course settles into a
     better term: better odds in an added term would cost a later graduation.
   - **Numbered parts.** Two parts of one course in one level (EN 580 and
     581, Workshop 1 and 2) run part 1 before part 2, and a pair planned the
     other way round trades terms. Parts share a title less a closing number;
     two surveys that only sit side by side in the numbering (AH 111 and AH 112)
     keep the seasons they run.
   - **Timing repair.** A course outside its Bulletin timing tries a term in
     its window at a fair chance or better, moving up to four courses along a
     chain.
   - **Timing and odds trades.** A course off its timing rule (Senior Design I
     a year early), or in a term that rarely runs it, trades places with a
     free elective or one or two courses of the same credits in a term where
     it fits, when they fit the term they take just as well. A prerequisite in
     the way moves a term earlier first (EC 224 before EC 405, two steps down
     the chain at most). With no direct trade, a course in the new term moves
     on to a free elective's seat in a third term and that free elective
     comes back (LC 480 a year earlier, so XL 479 joins the senior fall).
     A course with a corequisite trades too when the corequisite still comes
     with it or before it, and a course rescued from a term that rarely runs it
     may come before a lower course of its department: CH 550 leaves a fall at
     2% for a spring at 87%, and CH 225 takes its fall.
   - **Language back to back.** A language course a term past the one before
     it trades places with a course in the term right after that one, when
     that course runs about as well a term later (within 10 points, at a fair
     chance) and its prerequisites, corequisites and timing hold: LS 212 joins
     LS 211's next fall, and BI 203 moves to the spring. Failing that, the
     course before it moves up to the term right before it, trading with a
     course that can come sooner (LS 111 to fall 2029, CS 103 back a year).
     CGS core courses keep their terms.
   - **Timing into the plan's own terms.** A course still off its timing (a
     senior thesis in year 3 after a gap semester) moves to a term the plan
     already has where its timing holds, the added final term included,
     taking room there or a free elective's seat.
   - **Major cap relief.** A term over the major cap (`MAJOR_CAP_RELAXED`)
     passes one of its major courses to a free elective's seat, or trades it
     with a non-major course, where its rules hold and the cap holds there.
   - **Unused picks.** A pick the audit of the placed plan counts nowhere,
     that no placed course needs, is dropped before fill.
3. **Fill.** An abroad term left short of its load takes "Study abroad
   coursework" for the rest, and a program that lists no BU courses holds
   placeholders named for its areas of study; free electives fill terms toward 128, each in the term with the
   fewest elective-or-minor courses (then the fewest courses, then the
   earliest), so they spread out instead of piling up at the end; every fall
   and spring term before the last one then holds the load the student picked
   (3, 4 or 5 courses): a light term first pulls a course forward from the
   latest term it fits from (prerequisites, offering, timing and order all
   still hold), and takes a free elective when none does. A course that
   needs junior or senior standing gets free electives before it until the
   credits reach that standing, and a CGS plan's core terms take free
   electives (short ones for a small gap) until the core years reach 63 units.

Every item's `reason` is one short sentence on why it sits in that term,
since the audit already says which requirements it counts toward. In order
of precedence: its timing rule ("Writing seminars belong in your first
year."), its prerequisite chain ("Comes after CAS CS 112 and leads into CAS
CS 330."), or its offering pattern ("BU offers it in the fall."). Courses the
student chose start with "You picked this course."

Courses picked to fill a requirement must run at least half the time
(`AUTO_PICK_MIN`, 0.5); a slot with too few such courses keeps the rest as
candidates. A course is planned once: a cross-listing or a lettered variant
with the same title (CS 411 and CS 411E) counts as the same course.

## abroad.ts — study abroad terms

An abroad term (fall, spring or summer) holds the program's credit load
(`abroadLoad`: the program's `term_credits`, else 16) in courses from its list,
which `scripts/parse_abroad_courses.py` in bupath-data reads from the program
pages. `chooseAbroadCourses` runs before the planner chooses courses at BU, so
the rest of the plan works around the term:

1. **Required courses.** A required list that says "one", or a language list,
   takes one course: the one that fills a requirement, else the next in a
   sequence the student started, else the first level. Any other required
   list is taken whole, and a required course outside the language group
   stays in its own list (LS 241 in Madrid's "Other Required Courses").
2. **Open requirements.** One course at a time, scored by the requirements it
   fills (major 10, college 9, minor 8, special 7, Hub 4) less 6 for each
   prerequisite it still needs (at most 2); the audit runs again after each pick.
3. **Electives** with nothing left to take first, in the student's own
   departments, then with more Hub units, then lower numbers.

A language course goes one level past the student's level in that language
(the first level when it is new), one per language; a list "taught in Spanish"
asks for second-year Spanish first. The picks are placed like locked courses.
Their prerequisites and corequisites go in earlier terms; when the plan cannot
place one in time, the planner plans again without that pick (up to 3 times).
The credit load comes from the pages: a stated load that fits the season
(12–20 for a semester, 4–12 for a summer), else a course count the pages give
times the usual units, else 16 or 8. A program whose required lists add up to
more than 16 credits (one course per language list, each course of the
others, plus one when it asks for another elective) holds that load: 20 for
Madrid Engineering. A language major's own courses up to the abroad level
count as its own, so their chain costs nothing extra. A course whose
prerequisite asks for enrollment in a BU Study Abroad program (LC 312, PO 401)
is abroad only.

A list the program runs in one season ("Spring Only Courses") stays out of a
term in the other season, and its courses wait for a term at BU. An elective
pick passes by a course whose program-named courses after it need more
regular terms than remain before the target (`delays`). Host-university
courses the pages list as "equivalent to Boston University CAS PY 451" plan as
that BU course, and a language "equivalent to CAS LF 111 through the
300-level" becomes a placement list of the four language levels.

## timing.ts — pacing and term mix

Year of study counts from the entry term; summer closes the academic year, so
entering Fall 2026, Fall 2026 through Summer 2027 are year 1. A spring entrant
counts by terms instead: their first spring and fall are year 1. CGS keeps the
academic year, and for CGS students a sophomore-year rule outside the core
moves to year 3, when the major starts. Transfer credit from before BU adds a
year per 32 credits, up to junior standing (`standing.ts`), so a junior transfer
starts in year 3, takes a first-year course like a writing seminar in their
first BU year, and has two years to a 4-year target: `graduationTargetYears`
counts the whole degree. The final year is the year of the
target graduation term; a plan that runs late keeps senior-year courses in its
own last year.

**Timing table** (`DEFAULT_TIMING`, replaceable with `options.timing`). Each
row matches courses by code, pattern filter or title, can be limited to
schools, and names the validator issue it raises:

| Rule | Courses | When | Issue |
|---|---|---|---|
| first-year writing | CAS WR 111/112/120, any FYW course | year 1 | `FIRST_YEAR_WRITING_LATE` (error) |
| first-year experience | FY 101 | the first fall | `FIRST_YEAR_EXPERIENCE_NOT_FIRST_FALL` (warning) |
| second-year writing | CAS WR 150–159 | year 2 | `SECOND_YEAR_WRITING_OFF_YEAR` (warning) |
| language sequence | World Languages 1xx–2xx (LF, LS, LG, …), each after the course its prerequisites name; culture courses taught in English stay out | consecutive fall/spring terms | `LANGUAGE_SEQUENCE_GAP` (warning) |
| capstone | titles with capstone, thesis, senior seminar/project/design/portfolio | final year | `CAPSTONE_BEFORE_FINAL_YEAR` (warning) |
| level order | same school and department | lower level first | `LEVEL_ORDER` (info) |

Rules whose window is already behind the student (a junior with WR 120 still
to take) give way rather than block the plan.

**From the Bulletin.** `timingFromBulletin(sets, catalog)` reads requirement
labels and notes, and course descriptions, for a timing word ("typically",
"normally", "usually taken in", …) next to a year ("first year", "sophomore
year", "senior year"). Each hit becomes a `year_window` row raising
`BULLETIN_TIMING`, quoting the sentence.

A rule-tree node can also carry `timing` (`{ final_year?, min_year?, max_year? }`):
departmental honors puts its thesis courses in the final year and a junior
research seminar in year 3. Each node becomes a `final_year` or `year_window`
row raising `BULLETIN_TIMING`.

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
| `CGS_CORE_LATE` | error | a CGS core course after year 2 |
| `CGS_CORE_ORDER` | warning | a CGS core course before an earlier one in its department (RH 104 before RH 103) |
| `CGS_CONTINUATION_UNITS` | warning | years 1 and 2 reach fewer than 63 units |

## requirements.ts — requirement builder

`buildRequirements(selection, library)` turns a student's program choices
into the requirement sets the audit, credit check and planner take.
`selection` names the Bulletin year, the home college, the majors (the first is
the primary; later ones are a `double_major` or a `dual_degree`), minors,
special programs (honors) and an optional bachelor's-to-master's program with
its first graduate term. `library` holds the scrape's layer files
(`catalog/<year>/requirement_sets/`) and program files
(`catalog/<year>/programs/`); `node/load-bupath-data.ts` reads them with
`loadRequirementLibrary()`.

The sets come back in audit priority order: majors, the home college, any
dual-degree college, minors, special programs, the 4+1 graduate set, the HUB
and the university layer. `sources` says, for each set, which Bulletin year it
came from and why it is in the list. `totalCredits` is 128, or 160 with a dual
degree; `accelerated` goes straight into `Student.accelerated`.

- **Language requirement.** "Any later CAS LF course in the language sequence"
  takes only courses taught in the language (`in_language` on the filter,
  `taughtInLanguage` in `rules.ts`): a course whose title says English or
  translation, or whose only prerequisite is a writing seminar (CAS LF 459), is
  taught in English and stays out. Within one slot the audit prefers the course
  it names (LF 212) over one that only fits the pattern.
- **Transfer entry.** `selection.transfer` picks the Hub's transfer path (10
  requirements instead of 26), and MET students take it too. The service sets it
  from transfer standing unless the request says otherwise, and `setsForEntry`
  also drops parts written for the other kind of entry, such as a first-year
  seminar ("incoming first-year students").
- **Terms in residence.** A requirement taken every term in residence ("a
  music organization for units every term in residence, up to a maximum of
  eight terms") carries `each_term`, the units or courses one term holds.
  `setsForTermsAway` takes one term's share off for each fall or spring the
  student spends abroad, except with a program that gives music majors their
  lessons and ensembles, so a Bachelor of Music student in Padua plans seven
  ensembles instead of eight.
- **Bulletin year.** Each file comes from the requested year when BUPath has
  it, otherwise from the nearest year (the newer one on a tie), with a
  `CATALOG_YEAR_FALLBACK` warning naming both years.
- **Second majors.** A double major counts toward the home degree, so the
  other school's college layer stays out (`SECOND_COLLEGE_LAYER_SKIPPED`).
  A dual degree adds that school's layer and raises the total to 160 units
  (`SECOND_COLLEGE_LAYER_ADDED`). A program with a
  `second_major_college_layer` policy brings its college layer either way.
- **Honors in the major.** A departmental honors program (`kind: "honors"`)
  names its majors in a policy, `{ kind: "other", value: { honors_for: [...] } }`,
  and `HONORS_MAJOR_MISSING` fires when none of them is chosen.
  `listPrograms` returns them as `forPrograms`, so setup offers the honors
  program once its major is picked. GPA minimums sit in the program's notes.
- **4+1.** The graduate set keeps only the graduate half of the program: its
  "Complete the BA in …" line is the major already in the list, and
  `ACCELERATED_MAJOR_MISSING` fires when that major isn't chosen.
- **Layer files.** Cross-references that the list itself supplies ("see hub
  layer", the 128-unit total the audit counts) are dropped, and so are nodes
  whose `applies_to` excludes the student's own school (the MET exclusion for
  MET students).

| Code | Severity | Meaning |
|---|---|---|
| `PROGRAM_NOT_FOUND` | error | no Bulletin year lists the program |
| `PROGRAM_NO_RULES` | error | the program has no requirement list yet; it is left out |
| `CATALOG_YEAR_FALLBACK` | warning | rules come from another Bulletin year |
| `LAYER_NOT_FOUND` | warning | no university, HUB or college file for any year |
| `FORBIDDEN_PAIRING` | error | the Bulletin rules out the combination (quoted) |
| `MAJOR_MINOR_SAME_FIELD` | warning | a major and a minor in the same field |
| `SPECIALIZATION_WITH_ITS_MAJOR` | error | a specialization chosen alongside the major it includes |
| `DUPLICATE_PROGRAM` | error | the same program chosen twice |
| `WRONG_PROGRAM_KIND` | warning | e.g. a minor chosen as a major |
| `MAJOR_OUTSIDE_COLLEGE` | warning | the primary major belongs to another school |
| `SECOND_COLLEGE_LAYER_ADDED` / `_SKIPPED` | info | how a second major's school was handled |
| `ACCELERATED_MAJOR_MISSING` | error | the 4+1's undergraduate major isn't chosen |
| `HONORS_MAJOR_MISSING` | error | a departmental honors program is chosen without its own major |
| `CGS_CONTINUING_SCHOOL_MISSING` | error | `cgs` is on and the college is CGS itself |
| `CGS_NO_PATHWAY` | warning | `cgs` is on and no CGS Academic Pathway leads into the primary major |

## validate-input.ts — input checks

`validateInput({ catalog, student, now, leaves?, offeringHistory?, abroadPrograms?, plan?, transferStudent? })`
checks what a student entered before anything else runs. `now` is the current
term and `leaves` lists fall or spring terms on leave. Issues are sorted
errors first, each with `code`, `severity`, `courses`, term and `reason`:

| Code | Severity | Meaning |
|---|---|---|
| `INVALID_TERM` | error | a term code that is not a BU term |
| `TERM_BEFORE_ENTRY` | error | a BU course before the entry term |
| `TERM_GAP` | warning | a fall or spring with no courses, no leave and no abroad term |
| `TERMS_OUT_OF_ORDER` | info / error | history listed out of order (info); plan terms out of order (error) |
| `FUTURE_TERM_COMPLETED` | error / warning | completed in a future term (error) or the current one (warning) |
| `PAST_TERM_IN_PROGRESS` | warning | a past term still marked in progress |
| `CREDITS_INVALID` | error | negative or non-numeric credits |
| `CREDITS_DIFFER_FROM_CATALOG` | warning | credits outside the Bulletin's value or range |
| `TERM_CREDITS_IMPOSSIBLE` | error / warning | over 24 in a term or 12 in a summer session; 0 in a term with courses |
| `TOTAL_CREDITS_IMPLAUSIBLE` | warning | more than 200 credits in all |
| `EXTERNAL_CREDIT_OVER_LIMIT` | warning | AP, IB and transfer over 60 units (68 for transfer students) |
| `DUPLICATE_ENTRY` | error / warning | the same course twice in a term (error) or in two terms when not repeatable (warning) |
| `CROSS_LISTED_TWICE` | warning | both halves of a cross-listing |
| `COURSE_NOT_IN_CATALOG` | warning | a BU course the catalog doesn't have |
| `COURSE_NOT_IN_CATALOG_YEAR` | info | not in that year's Bulletin |
| `NOT_OFFERED_THAT_TERM` | warning / info | no section in that term's schedule (warning); never runs in that season (info) |
| `PREREQ_MISSING_FROM_HISTORY` | info | a completed course whose prerequisite isn't in the history before it; BUPath counts it as done (`implied.ts`) |
| `GRADUATION_TARGET_INVALID` | error | a target other than 3, 3.5 or 4 years |
| `GRADUATION_TARGET_PAST` | error | the target term has already gone by |
| `GRADUATION_TARGET_UNREACHABLE` | warning / error | the credits still needed don't fit at this load (warning) or even at overload with summers (error) |
| `ABROAD_TERMS_OVERLAP` | error | two programs in one term |
| `ABROAD_TERM_PAST` | warning | an abroad term already past |
| `ABROAD_SEASON_MISMATCH` | warning | the program doesn't run that season |
| `ABROAD_PROGRAM_UNKNOWN` | warning | BUPath has no such program |
| `LOAD_INVALID` | error | a load other than 3, 4 or overload |
| `LOAD_CONFLICT` | warning / info | locked or planned courses past the load, summer courses with summers off, overload on with no term past 18 |
| `LOCKED_IN_PAST` | warning | a locked course in a past term |
| `CGS_FALL_ENTRY` | warning | a CGS student entering in the fall; the core starts the next spring, and the plan starts there too |

## implied.ts — courses a record implies

A student in fourth-semester Spanish has the Spanish before it, and a student who took Calculus II has Calculus I,
even when neither shows on the record (placement, high school, or a course BU waived). `withImplied` walks each
completed or in-progress course's prerequisites and adds the ones the record lacks, and theirs in turn: every part
of "all of", the first unmet parts of "n of", and for "one of" the option the student's programs name, then one in
the course's own department, then the first BU lists (MA 225 brings MA 124 and MA 123 for a math major). Each added
course is undated, carries 0 credits and the source of the course that implies it, so it meets prerequisites and
requirements while the degree still needs its 128 credits. `service.ts` adds them when it builds the student; the
input check reads the record as entered and notes each course BUPath counts as done.

## cgs.ts — College of General Studies

CGS students start in January, take the two-year CGS core, and finish their
degree in the school they continue into. `selection.cgs: true` says so; then
`selection.college` is that continuing school and the majors and minors are
its programs. An entry term in the fall moves to the January after it
(`studentOf` in `service.ts`), so the plan starts with the CGS spring term.

- **Requirement sets.** The builder adds the CGS Program of Study and the CGS
  school set (continuation rules) as `college`-layer sets after the continuing
  school's own college set, so the core overlays the HUB and the major as any
  college set does. `BuiltRequirements.cgs` names both set ids and goes into
  `Student.cgs`. The Bulletin names CGS RH/HU/SS 104 and the schedule lists the
  London sections as 104E, so each named CGS course also accepts its E code;
  the planner takes whichever of the two the newest Bulletin lists.
  Structured references in layer files (`program_id`, `requirement_set`) and
  unit totals over `any_course` are dropped like the free-text ones; the CGS
  63-unit rule becomes a plan check. Pattern filters now read `exclude_schools`.
- **Calendar.** `cgsCalendar(entry)`: the first spring (Boston), Summer 1 (the
  six-week London or New England Studies term), then the fall and spring of
  year 2. `cgsTermFor` follows the Program of Study outline: 103 in the first
  spring, 104 (any section letter) in the summer, 201 in the fall and 202 in
  the spring. Other CGS courses are electives.
- **Core picks.** `cgsCore` lists the core still to take: named courses as
  the program names them (the catalog's code, so HUB units count), and for
  "two other HU/SS courses" the first-year course, then the second-year course
  that keeps fall and spring of year 2 even.
- **Planner.** Core courses go first, each in its term; the summer term opens
  even when summers are off and holds only the core. Major courses and courses
  for the continuing school's college set start in year 3, a timing rule that
  relaxes like the others (`TIMING_RELAXED`); courses other planned courses
  build on (Economics principles, Questrom foundations) may go in years 1–2 in
  the room the core leaves. "Any course" slots fill last, from courses other
  requirements already chose. Reasons: "Part of the CGS core." and "CGS
  students take a summer term after their first spring."
- **Graduation target.** `degreeTarget(student)`: for a January start the
  summer term stands in for a fall, so 4 years ends in the spring of year 4
  (Spring 2027 entry → Spring 2030): seven fall/spring terms and the summer.
- **Checks.** The CGS core counts as running in its own term, so it raises no
  `UNLIKELY_OFFERED`; `CGS_CORE_LATE`, `CGS_CORE_ORDER` and
  `CGS_CONTINUATION_UNITS` cover the core (see validate.ts), and
  `CGS_FALL_ENTRY` the entry term.
- **Credit check.** The summer counts at its core credits, and each core term
  counts its core courses at their own credits (several carry 5) plus the rest
  of the load, up to 18.

## Backend API

One route handler, `POST /api/engine/<op>`, takes a JSON body and returns
JSON. Server Components can skip HTTP and call the same functions from
`lib/engine/server` (`import "server-only"`). Most operations take the
student as the app stores it:

```ts
{
  student: {
    entryStrm: "2258",
    history: CourseRecord[],          // from the transcript import, then edited
    prefs: Preferences,               // load, summer, AP, abroad, target, must-take, locked
    selection: { catalogYear, college, majors: [{ programId, mode? }], minors, special?, accelerated? },
    leaves?: Strm[], transferStudent?: boolean,   // default: 32+ transfer credits from before BU
  },
  now?: "2268",                       // the current term; default is today's
}
```

| `op` | Body | Returns |
|---|---|---|
| `status` | — | data source, course and program counts, schedule terms, load timings |
| `programs` | — | every program for the chooser: id, name, kind, school, Bulletin years |
| `transcript` | `{ text }`, `{ html }`, `{ pdfBase64 }`, or multipart `file` | matched lines, program suggestions, issues, and `history` records ready to review |
| `check-input` | student (+ `plan`) | `validateInput` issues |
| `audit` | student (+ `plan`) | `requirements` (sets' sources, issues, total credits) and the `audit` |
| `credit-check` | student | the credit check: needed vs. capacity, alternatives |
| `plan` | student (+ `startStrm`, `options`) | `requirements`, `plan`, its `audit`, and `validatePlan` issues |
| `check-plan` | student + `plan` | `validatePlan` issues for an edited plan |
| `offerings` | `{ courses, terms? }` | predictions from the offering table (at most 2,000 course-term pairs) |
| `late-options` | student | ways to finish sooner when the plan runs late: summer, a fifth course, no gap semester, or summer and a fifth course together when neither alone is on time, each with its graduation term |
| `hub-alternatives` | student + `plan`, `code`, `strm` | for a course that counts only toward the HUB: courses with the same units, at least 50% likely that term, prerequisites met |
| `elective-alternatives` | student + `plan`, `code`, `strm` | for a course chosen for an elective or a choice list: other courses the same requirement accepts, at least 50% likely that term, prerequisites met, each checked by auditing the swapped plan; `keepsHub` says whether its HUB units stay covered |
| `abroad-alternatives` | student + `plan`, `strm`, `code?` | for a course in an abroad term: the program's other courses with prerequisites met, each audited with the swap made: `counts` (the requirements it fills) and `keeps` (whether the plan's requirements stay covered) |

Errors in the request come back as `400 { error }`; an unknown `op` is a 404.

**Loading.** `node/engine-data.ts` reads everything once per server process
(`instrumentation.ts` starts it at boot) and keeps it in module scope:

- **Source.** Local Supabase through its REST API when
  `BUPATH_SUPABASE_URL` and `BUPATH_SUPABASE_KEY` are set and it answers.
  Otherwise the scrape's JSON in `BUPATH_DATA` (default
  `~/Desktop/bupath-data/data`), read-only.
- **Missing course list.** While the scrape has no `courses_all.json`, courses
  are built from schedule sections (title, units, HUB units) and the
  requirement trees, so they carry no prerequisites or descriptions yet.
  `status` reports this as `catalogSource: "schedule"`.
- **Indexes.** The catalog index (department, school, HUB unit), Bulletin
  timing rows from course descriptions, and requirement sets per selection
  are built once and reused.
- **Offering table.** The table covers every course for 6 years of terms from
  now, calibrated on the newest complete academic year. It is saved to
  `.next/cache/bupath/` under a fingerprint of the data files, so a restart
  reads it back. Courses or terms outside it fall back to the model.

**Speed** (`__tests__/benchmark.test.ts`, real scrape: CAS Economics +
Mathematics double major with a Philosophy minor, one year in; median of 5 on a
busy laptop):

| Step | Target | Measured |
|---|---|---|
| input checks | 50 ms | 0.1–0.3 ms |
| requirements + audit | 100 ms | 3–5 ms |
| credit check | 150 ms | 3–7 ms |
| full plan with its checks | 500 ms | 77–115 ms |
| plan check | 150 ms | 9–24 ms |
| loading, first start | — | about 8 s (offering table built) |
| loading, later starts | — | about 1.5 s (table read from cache) |

## Open points

- The Supabase source follows the migration's tables (`courses`,
  `course_offerings`, `requirement_sets` + `rules`, `program_policies`,
  `programs`, `abroad_programs`); it has not been run against a live
  database yet because local Supabase was not running.

- `buildRequirements` returns 160 for a dual degree; the planner and schedule
  checks still count toward `BU_RULES.totalCredits` (128) until that total is
  threaded through them (the audit already takes `options.totalCredits`).
- The university's 12-units-unique-to-each-minor rule travels as a policy;
  the audit does not enforce it yet.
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
