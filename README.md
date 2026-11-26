## BU Path

## Getting Started

First, run the development server:

```bash
npm install 
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

## Backend

The backend has two parts so far:

- **Engine** (`lib/engine/`): audit, credit check, offering prediction, planner and schedule checks
- **Transcript reader** (`lib/engine/transcript/`)

Both are pure TypeScript, deterministic and server-only. They use counting, graph algorithms and a small statistical model, with no LLM calls and no ML libraries. The same input always gives the same output, and every result carries a `reason`. Neither is wired to routes or UI yet.

Full module docs: [lib/engine/README.md](lib/engine/README.md) · [lib/engine/transcript/README.md](lib/engine/transcript/README.md)

```mermaid
flowchart LR
  subgraph data["Catalog data · ~/Desktop/bupath-data"]
    C[courses]
    R[requirement rule trees]
    S[sections by term]
    A[abroad programs]
  end

  T[/"Transcript<br/>PDF · HTML · text"/] --> TR["transcript/<br/>readTranscript"]
  TR -->|course lines| M["matchCourseLines"]
  C --> M
  M -->|course history| ST[(Student<br/>history + preferences)]

  C & R & A --> AD["adapters.ts<br/>scrape rows → engine types"]
  S --> AD
  AD --> OF["offering.ts<br/>P(course runs in term)"]
  AD --> AU["audit.ts<br/>min-cost flow assignment"]
  ST --> AU
  AU --> CC["capacity.ts<br/>credit check"]
  CC -->|fits| PL["planner.ts<br/>term placement"]
  CC -->|over capacity| CF{{student confirms}}
  CF --> PL
  OF --> PL
  AU --> PL
  PL --> P[(Plan)]
  P --> VA["validate.ts<br/>schedule issues"]
  OF --> VA
  P --> AU
```

### Data contracts

- **Catalog source:** the one-time scrape in `~/Desktop/bupath-data`, which holds `data/` JSON and `supabase/migrations/*_catalog_schema.sql`. `adapters.ts` maps its snake_case rows to engine types; the loader in `lib/engine/node/` is only for tests.
- **Rule tree nodes:**
  - `course`, `all_of`, `one_of`, `n_of`, `credits_from`, `pattern`, `exclusion`, `max_from`
  - plus `condition` in prerequisite trees
  - every node can carry `label`, `note` and `source_url`
- **Requirement layers:** `university`, `hub`, `college`, `major`, `minor`, `special`.
  - Majors, minors and special programs *consume* courses.
  - University, HUB and college requirements *overlay* them.
  - Policies: `double_count_cap`, `shared_credits` (4+1) and `forbidden_pairing`.
- **Term codes:** PeopleSoft `strm`. `2268` = Fall 2026; the last digit is the season: 1 spring, 5 summer 1, 6 summer 2, 8 fall.
- **`BU_RULES`:**
  - 128 credits to graduate
  - 12 credits = full time
  - over 18 credits = overload
  - 4 credits a course
  - 2 courses per summer session
- **Student:**
  - course history: `source` BU / AP / IB / transfer / abroad; `status` completed / in progress / failed / withdrawn; pass/fail only
  - preferences: load 3, 4 or 5 courses; summer and AP on/off; abroad terms; graduation target 4, 3.5 or 3 years; must-take and locked courses; offering threshold

### Engine modules

| File | Entry point | What it computes |
|---|---|---|
| `audit.ts` | `buildPool`, `audit` | Status per rule node (`satisfied`, `in_progress`, `in_plan`, `missing`, `unresolved`), courses and credits applied, `under` / `over` per layer, free-elective room, and the open leaves the planner fills |
| `flow.ts` | min-cost flow | Solver behind the audit's course-to-requirement assignment |
| `capacity.ts` | `creditCheck` | Whether the chosen programs fit before the graduation target: `fits` or `over_capacity`, the gap, extra terms, alternatives |
| `offering.ts` | `fitOfferingModel`, `fitCalibration`, `backtestOfferings` | Calibrated probability that a course runs in a future term, with confidence and reason |
| `planner.ts` | `planDegree` | Semester-by-semester plan plus its audit |
| `validate.ts` | `validatePlan` | Every issue in a plan, each with code, severity, courses, term and reason |
| `rules.ts`, `terms.ts`, `types.ts` | | Course matching and pattern filters, term arithmetic, shared types |

**Audit.**
1. Each rule tree compiles into slots (leaves that take courses) joined by `all` and `choice` nodes.
2. Courses are assigned to slots by a min-cost flow, where each unit of flow is one course filling one slot, weighted by its credits. That gives the assignment covering the most credits, which a greedy pass can miss.
3. Choices between branches are enumerated, and the one with the fewest unmet credits wins.
4. `max_from` becomes a capacity gate and `exclusion` removes courses from a slot.
5. Consuming programs are solved in priority order, with `double_count_cap` gates between them.
6. For a 4+1, courses from the graduate start term on count only toward the master's, and shared undergraduate credits pass through a `shared_credits` gate.
7. Requirements written only as free text come back `unresolved`, with an estimated size.

**Credit check.**
- needed = the largest of:
  - credits short of 128
  - missing requirement credits after double counting
  - missing HUB credits
- capacity = the sum over remaining terms:
  - fall and spring: load × 4 credits
  - abroad terms: the program's credits
  - summer: 2 × 4 credits per session, only when summer is on

**Offering prediction.**
1. Season-specific counts since Fall 2022, each past term weighted `0.75^age`.
2. A Beta prior pooled by department and level, with strength κ = 1.
3. Pattern detection: every term, fall only, spring only, summer only, alternate years, new, or dropped from the current Bulletin (probability × 0.1).
4. Isotonic calibration, so the probabilities match observed rates.
5. A time-split backtest (fit through 2024-25, test on 2025-26) reports Brier scores against the baseline "ran the same season each of the last two years". `npm run backtest` uses real schedules once `data/schedule/` has complete 2023-24 to 2025-26 terms, and synthetic history until then.

**Planner.**
1. **Choose courses:** must-take first, then courses for each open requirement, layer by layer. They are ranked by how many requirements each fills, how likely it is to run, how many prerequisites it still needs, and level. Prerequisites and corequisites are added until every chain is complete.
2. **Place them:**
   - locked courses stay where they are
   - the rest go in topological order, longest prerequisite chain first
   - each goes to the earliest term with prerequisites done, room under the load and the 18-credit line, and an offering probability of at least 0.5
   - otherwise it swaps with another course, gets flagged `LOW_OFFERING_PROBABILITY`, or opens a term past the target (`PAST_TARGET`)
   - the graduate courses of a 4+1 go in the linked year
3. **Fill:** placeholders for abroad terms, then free electives up to 128 credits.

Pacing rules are in progress on the engine branch and not merged yet: year timing (first-year writing seminar in year 1, language sequences in consecutive terms, capstones last) and the per-term mix (about 2 major, 1 college or HUB, 1 elective).

**Schedule checks.** `validatePlan` issue codes:
- prerequisites and corequisites: `PREREQ_ORDER`, `PREREQ_UNMET`, `PREREQ_NEEDS_CHECK`, `COREQ_TERM`, `COREQ_UNMET`
- courses: `DUPLICATE_COURSE`, `UNLIKELY_OFFERED`, `ABROAD_NOT_OFFERED`
- term credits: `TERM_UNDER_FULL_TIME`, `TERM_OVERLOAD`
- requirements: `MAX_FROM_EXCEEDED`, `EXCLUSION_VIOLATION`, `FORBIDDEN_PAIRING`, `REQUIREMENT_UNPLANNED`, `REQUIREMENT_NEEDS_REVIEW`
- graduation and totals: `GRADUATION_LATE`, `SHARED_CREDITS_EXCEEDED`, `TOTAL_CREDITS_UNDER`

### Transcript reader

```ts
import { readTranscript, matchCourseLines } from "@/lib/engine/transcript";

const result = await readTranscript(input);              // PDF bytes, HTML or pasted text
const matched = matchCourseLines(result.lines, lookup);  // lookup({ school, dept, number, code })
```

- **Input detection:** `%PDF-` bytes, then HTML tags, then plain text.
  - PDFs are read with `pdfjs-dist` text positions. Rows are grouped by baseline, the page is tested as two columns at each candidate gap, and the reading that yields the most recognizable transcript text wins. The rotated watermark is dropped.
  - HTML table cells become fields, and a `<br>` inside a cell continues a title.
- **Sections:**
  - program history: the latest active entry becomes program suggestions
  - course record: term blocks of course, title, units, grade
  - transfer credit
  - test credit
  - The header, totals, GPA rows, honors lines and page furniture are skipped.
- **Output:** `TranscriptResult { lines, programs, issues }`.
  - Each `CourseLine` holds `term`, `school`, `dept`, `number`, `title`, `units`, `status`, `source` (`BU` / `AP` / `transfer`) and `flags`.
  - Flags: `special-topic`, `generic-level-credit` (`TR` codes), `no-bu-code`, `unknown-grade`, `incomplete`.
- **Status from the grade:**
  - a passing grade, P, CR or S → `completed`
  - F, W, NP and similar → `not_completed`
  - blank → `in_progress`, or `registered` before the term starts
  - NG with 0 units → skipped
- **Privacy:** input is parsed in memory and never stored. Output has no grades, GPA, names, BU IDs or birth dates, and the text in `issues` is redacted. A test enforces this. Fixtures are synthetic.
- **Matching:** `matchCourseLines` marks each line `matched` (with the catalog course) or `unmatched` (`no-bu-code`, `generic-level-credit`, `not-in-catalog`).

### Tests

```bash
npm test
```

```bash
npm run backtest
```

Vitest suites live in `lib/engine/__tests__/` and `lib/engine/transcript/transcript.test.ts`.
