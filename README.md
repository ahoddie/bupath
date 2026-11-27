## BU Path

## Getting Started

First, run the development server:

```bash
npm install 
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

## The app

Students open BUPath with no login. Everything they enter stays in their own browser (`localStorage` key `bupath-v4`).

- **Home:** a welcome and four boxes for Plan, Progress, Courses and Export. Pick a college and programs, or read in a transcript, and BUPath fills in every semester to graduation.
- **Plan:** one column per term. Drag a course to another term, or press and hold on a phone, and the plan checks itself again. Click or tap a course to open its details; a press that ends where it started counts as a tap, so a slightly shaky click still opens it. The details show what the course counts toward, one BU Hub list that marks the areas it fills for you, and the chance BU offers it each term. Courses picked for an elective, a choice list, a minor that takes any course or a Hub area list other courses that count the same way and run at least half the time that term, each with a Swap button. The summary panel shows progress for each requirement, with links to find more courses and to export the plan. Each item under "Still to fit in" opens Courses filtered to what that requirement accepts.
- **Finishing sooner:** when a plan runs past four years, the Review step shows the ways to finish on time (summer terms, a fifth course, an overload, no gap semester) before the plan is built.
- **Progress:** what's done, in progress and still to come, requirement by requirement.
- **Courses:** search the whole BU catalog or only your own courses. Filter by college, department, BU Hub area, level, the term it's usually offered and prerequisites. A link from a requirement opens it with that requirement's filters set, shown as "Courses for …".
- **Export:** a workbook for Google Sheets or Excel with the plan by term and a Requirements sheet (requirement, courses, still needed, status).

Design rules live in `AGENTS.md`. The app frame (top bar, filter bar, details panel) and every term card's header use a light stone color around a white workspace.

## Backend

Two server-side parts so far, both plain TypeScript with no AI. The same input always gives the same output. The app reaches them through API routes.

```mermaid
flowchart LR
  T[/Transcript/] --> TR[Transcript reader]
  TR --> H[(Course history)]
  H --> IN[Input checks]
  S[/Programs chosen/] --> RB[Requirement builder]
  D[(Catalog data)] --> RB
  RB --> AU[Audit]
  IN --> AU
  AU --> CC{Credit check}
  CC -->|fits or confirmed| PL[Planner]
  D --> OF[Offering prediction]
  OF --> PL
  PL --> P[(Plan)]
  P --> VA[Schedule checks]
```

### Engine (`lib/engine/`)

- **Requirement builder:** turns a student's catalog year, college and programs into the full list of requirements (university, HUB, college, majors, minors, special programs, 4+1), and blocks combinations BU doesn't allow.
- **Input checks:** flags entered history that doesn't make sense, like gaps between semesters, credits that don't match the catalog, or duplicate courses.
- **Audit:** matches a student's courses to every requirement (university, HUB, college, majors, minors, special programs) and reports what's done, planned and missing. It uses an optimal assignment so courses that can count twice are used well.
- **Credit check:** compares the credits the chosen programs need with the room left before the graduation target, and flags plans that won't fit.
- **Offering prediction:** a statistical model of each course's schedule history since Fall 2022 that gives the chance it runs in a future term, with a confidence level. It's calibrated and tested against past terms.
- **Planner:** builds a semester-by-semester plan in prerequisite order, within the credit limits, in terms where courses are likely to run. It follows year timing (writing seminar in year 1, language courses back to back, capstones last) and aims for about 2 major, 1 college or HUB and 1 elective course a term.
  - **Hub courses:** picked as a set, fewest courses first, since one course can carry several Hub units. Ties go to courses in the departments of the student's own majors and minors, then to intro-level courses that run often. A Hub pick starts no new language: language courses come only in a language the student already takes.
  - **Electives:** caps inside a list hold while choosing ("at most one B-list course outside MO"), a list whose courses are all 500-level (MET Urban Affairs) takes 500-level courses, and a course listed for several terms ("Theatre in Practice, 2 terms") repeats.
  - **On time:** before adding a term past graduation, the planner tries to move each course into a regular term, shifting up to four other courses along a chain to make room. Computer, Electrical, Mechanical and Biomedical Engineering all fit in eight terms at four courses a term.
  - **Requirement versions:** a program with a "before Fall 2025" and an "after Fall 2025" version uses the one that matches the student's first term. Wheelock's old SED codes and new WED codes count as the same course.
- **College of General Studies:** CGS students start in January (a student who enters "Fall 2026" starts classes in January 2027), take the two-year CGS core (spring, a six-week summer in London or Boston, then sophomore year), and continue into CAS, COM, Questrom, Wheelock or another school. The plan places the core in its terms, counts the summer, starts the major in year 3 and aims for graduation in the spring of year 4.
- **Schedule checks:** lists problems in a plan, such as prerequisite order, credit load, unlikely terms, missing requirements and graduating late.

**API:** one route, `POST /api/engine/<op>`, with operations for status, programs, transcript import, input checks, audit, credit check, plan, plan checks, offerings, late options (`late-options`), Hub swaps (`hub-alternatives`) and elective swaps (`elective-alternatives`). The catalog loads once per server and stays in memory. On the real data an audit takes a few milliseconds and a full plan under half a second.

### Transcript reader (`lib/engine/transcript/`)

Reads a BU unofficial transcript (PDF, web version or pasted text) and returns each course with its term, credits, status and source (BU, AP or transfer), plus suggested programs. Grades only set the status and are thrown away. The transcript is never stored, and personal details are left out.

### Course search (`lib/engine/course-search.ts`)

Finds the course a student means from a code, a title, a nickname or a few words, typos included: "intro micro" finds CAS EC 101 Introductory Microeconomic Analysis, and "vomputer systems" finds CAS CS 210 Computer Systems. It's plain counting and edit distance, with no learned model.

- **Index:** built once per server, right after the first course lookup, so the first search finds it ready. It maps title and description words to courses, keeps a sorted word list for prefixes and a three-letter map of title words for typos. Words are lowercased with accents, plurals and roman numerals evened out (Calculus II matches calc 2).
- **Matching:** each word in the query can match a title word exactly, as a prefix ("intro", "calc", "psych"), through a small hand-made list of abbreviations ("orgo", "lin alg", "diffeq"), or within a few typing errors (Damerau-Levenshtein, more edits for longer words). Description words count for less.
- **Codes, departments and the Hub:** "ec101", "cas ec 101", "econ 101" and "comp sci 111" all read as codes, with department names and nicknames mapped to department codes. BU Hub names and codes ("qr2", "writing intensive", "social inquiry") pick courses that carry the unit.
- **Ranking:** exact code first, then the whole title, then the query as a phrase in the title, then every word found in the title, then matches that need the description, then partial matches. Ties go to courses in the current Bulletin, that ran lately with many sections, at a lower level. An abroad-only copy of a home course stays out of the list unless its code is typed.
- **Filters:** `POST /api/courses` also takes `school` (one prefix or several, like `SED,WED`), `dept`, `hub`, `level` (`100` to `400`, `500` for graduate), `season` (`fall`, `spring` or `summer`, from the schedule history), `open` (no prerequisites listed), `only` (a list of codes) and `need` (a requirement's named codes and pattern filters, matched with the audit's own `matchesFilter`). With a school set, the response lists its departments. Filters work with or without a query.
- **Speed:** a few milliseconds a query on the full catalog of about 16,500 courses.

The word lists live in `lib/engine/course-search-terms.ts`. `lib/engine/__tests__/course-search.real.test.ts` runs 61 student queries against the real catalog.

Full details: [lib/engine/README.md](lib/engine/README.md) · [lib/engine/transcript/README.md](lib/engine/transcript/README.md)

### Tests

```bash
npm test
```
