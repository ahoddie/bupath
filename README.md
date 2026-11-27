<p align="center"><img src="public/img/bupath-logo.svg" width="96" alt="BUPath logo"></p>

<h1 align="center">BUPath</h1>

<p align="center">Plan every BU semester to graduation, with your major, the Hub and your college's requirements in one place.</p>

## Getting started

```bash
npm install
npm run dev
```

Then open [http://localhost:3000](http://localhost:3000).

## The app

BUPath needs no login. Everything a student enters stays in their own browser, under the `localStorage` key `bupath-v4`.

- **Home:** pick a college and programs or read in a transcript, and BUPath fills in every semester to graduation.
- **Plan:** one column per term. Drag a course to move it, or press and hold on a phone. A tap opens the course: what it counts toward, the Hub areas it fills and its chance of running each term. Picks for an elective, a choice list or a Hub area offer other courses that count the same way, each with a Swap button. The summary panel tracks every requirement, and each item under "Still to fit in" opens Courses with that requirement's filters.
- **Finishing sooner:** a plan past four years shows the ways to finish on time, such as summer terms, a fifth course or skipping a gap semester.
- **Progress:** what's done, in progress and still to come, requirement by requirement.
- **Courses:** search the whole catalog or your own courses, filtered by college, department, Hub area, level, usual term and prerequisites.
- **Export:** a Google Sheets or Excel workbook with the plan by term and a Requirements sheet.

Design rules live in `AGENTS.md`.

## Backend

Plain TypeScript with no AI: the same input always gives the same output. The app reaches it through API routes.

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

- **Requirement builder:** turns a catalog year, college and programs into every requirement a student has, and blocks combinations BU doesn't allow.
- **Input checks:** flags history that doesn't add up, like gaps between semesters, wrong credits or duplicates.
- **Audit:** matches courses to requirements with an optimal assignment, so a course that can count twice is used well, and reports what's done, planned and missing.
- **Credit check:** compares the credits the programs need with the room left before graduation.
- **Offering prediction:** a calibrated model of each course's schedule history since Fall 2022 that gives its chance of running in a future term.
- **Planner:** builds the plan term by term in prerequisite order, within the credit limits, in terms where courses are likely to run. It aims for about two major courses, one college or Hub course and one elective a term.
  - **Hub courses:** chosen together, fewest courses first, favoring the departments of the student's majors and minors and then intro courses that run often. A Hub pick stays in a language the student already takes.
  - **Electives:** caps inside a list hold, an all-500-level list takes 500-level courses, and a course listed for several terms or units repeats.
  - **Timing:** writing seminars in year 1, languages back to back, capstones in the final year, 500-level courses from year 3. A course that lands outside its Bulletin timing gets moved into a term that fits, shifting other courses to make room. A spring entrant's first year is their first spring and fall.
  - **On time:** before adding a term, the planner moves courses into regular terms along short chains. The engineering majors fit in eight terms.
  - **Standing:** a course that needs junior or senior standing gets the credits for it by its term.
  - **Transfers:** 32 transfer credits count as a year, so a junior transfer starts in year 3 with two years to graduation and the Hub's transfer requirements. Transfer courses count toward the degree and the major, and AP and IB exams also count toward the Hub.
  - **Requirement versions:** a program with versions before and after Fall 2025 uses the one that matches the first term. Wheelock's SED and WED codes count as the same course.
- **College of General Studies:** CGS students start in January, so a "Fall 2026" entry starts classes in January 2027. The plan places the two-year core with its London or Boston summer, reaches the 63 units needed to continue, starts the major in year 3 and aims for graduation in spring of year 4.
- **Schedule checks:** lists problems such as prerequisite order, credit load, unlikely terms, missing requirements and graduating late.

**API:** `POST /api/engine/<op>` for status, programs, transcript import, input checks, audit, credit check, plan, plan checks, offerings, `late-options`, `hub-alternatives` and `elective-alternatives`. The catalog loads once per server. An audit takes a few milliseconds and a full plan about a third of a second.

### Transcript reader (`lib/engine/transcript/`)

Reads a BU unofficial transcript as a PDF, web page or pasted text, and returns each course with its term, credits, status and source: BU, AP, IB or transfer. A transfer course with no BU equivalent still counts as elective credit. Grades only set the status and are then dropped. Nothing is stored.

### Course search (`lib/engine/course-search.ts`)

Finds a course from a code, title, nickname or a few words, typos included: "intro micro" finds CAS EC 101 and "vomputer systems" finds CAS CS 210. It's plain counting and edit distance.

- **Index:** built once per server, mapping title and description words to courses, with prefixes and three-letter pieces for typos. Accents, plurals and roman numerals are evened out, so calc 2 matches Calculus II.
- **Matching:** each query word matches a title word exactly, as a prefix, through a short list of abbreviations like "orgo" and "diffeq", or within a few typing errors. Description words count for less.
- **Codes and the Hub:** "ec101", "econ 101" and "comp sci 111" read as codes, and Hub names like "qr2" or "social inquiry" pick courses that carry the unit.
- **Ranking:** exact code, then whole title, then phrase, then every word in the title, then description matches. Ties go to current Bulletin courses that ran lately with many sections.
- **Filters:** `POST /api/courses` takes `school`, `dept`, `hub`, `level`, `season`, `open`, `only` and `need`, the last one a requirement's own courses and patterns. Filters work with or without a query.
- **Speed:** a few milliseconds a query across about 16,500 courses.

The word lists live in `lib/engine/course-search-terms.ts`, and `lib/engine/__tests__/course-search.real.test.ts` runs 61 student queries against the real catalog.

Full details: [lib/engine/README.md](lib/engine/README.md) · [lib/engine/transcript/README.md](lib/engine/transcript/README.md)

### Tests

```bash
npm test
```
