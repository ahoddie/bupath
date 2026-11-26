## BU Path

## Getting Started

First, run the development server:

```bash
npm install 
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

## Backend

Two server-side parts so far, both plain TypeScript with no AI. The same input always gives the same output. They're reachable through one API route but not wired to the UI yet.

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
- **College of General Studies:** CGS students start in January, take the two-year CGS core (spring, a six-week summer in London or Boston, then sophomore year), and continue into CAS, COM, Questrom, Wheelock or another school. The plan places the core in its terms, counts the summer, starts the major in year 3 and aims for graduation in the spring of year 4.
- **Schedule checks:** lists problems in a plan, such as prerequisite order, credit load, unlikely terms, missing requirements and graduating late.

**API:** one route, `POST /api/engine/<op>`, with operations for status, programs, transcript import, input checks, audit, credit check, plan, plan checks and offerings. The catalog loads once per server and stays in memory. On the real data an audit takes a few milliseconds and a full plan about 100 ms.

### Transcript reader (`lib/engine/transcript/`)

Reads a BU unofficial transcript (PDF, web version or pasted text) and returns each course with its term, credits, status and source (BU, AP or transfer), plus suggested programs. Grades only set the status and are thrown away. The transcript is never stored, and personal details are left out.

### Course search (`lib/engine/course-search.ts`)

Finds the course a student means from a code, a title, a nickname or a few words, typos included: "intro micro" finds CAS EC 101 Introductory Microeconomic Analysis, and "vomputer systems" finds CAS CS 210 Computer Systems. It's plain counting and edit distance, with no learned model.

- **Index:** built once per server, right after the first course lookup, so the first search finds it ready. It maps title and description words to courses, keeps a sorted word list for prefixes and a three-letter map of title words for typos. Words are lowercased with accents, plurals and roman numerals evened out (Calculus II matches calc 2).
- **Matching:** each word in the query can match a title word exactly, as a prefix ("intro", "calc", "psych"), through a small hand-made list of abbreviations ("orgo", "lin alg", "diffeq"), or within a few typing errors (Damerau-Levenshtein, more edits for longer words). Description words count for less.
- **Codes, departments and the Hub:** "ec101", "cas ec 101", "econ 101" and "comp sci 111" all read as codes, with department names and nicknames mapped to department codes. BU Hub names and codes ("qr2", "writing intensive", "social inquiry") pick courses that carry the unit.
- **Ranking:** exact code first, then the whole title, then the query as a phrase in the title, then every word found in the title, then matches that need the description, then partial matches. Ties go to courses in the current Bulletin, that ran lately with many sections, at a lower level. An abroad-only copy of a home course stays out of the list unless its code is typed.
- **Speed:** a few milliseconds a query on the full catalog of about 16,500 courses.

The word lists live in `lib/engine/course-search-terms.ts`. `lib/engine/__tests__/course-search.real.test.ts` runs 61 student queries against the real catalog.

Full details: [lib/engine/README.md](lib/engine/README.md) · [lib/engine/transcript/README.md](lib/engine/transcript/README.md)

### Tests

```bash
npm test
```
