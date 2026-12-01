<h1 align="center"><img src="public/img/bupath-logo.gif" width="360" alt="BUPath"></h1>

<p align="center">Plan every BU semester to graduation, with your major, the Hub and your college's requirements in one place.</p>

## Getting started

```bash
npm install
npm run dev
```

Then open [http://localhost:3000](http://localhost:3000).

## The app

BUPath needs no login. Everything a student enters stays in their own browser, under the `localStorage` key `bupath-v4`.

- **Home:** pick a college and programs from BU's full-time colleges, or read in a transcript, and BUPath fills in every semester to graduation. A new student starts with the next semester, which moves forward as each one begins. A program missing from the chosen Bulletin year shows the year it uses on its chip.
- **Setup:** courses added by hand start with Before BU for AP, IB and transfer credit. An AP or IB exam opens the BU courses that exam counts as, from BU's Advanced Credit Guide 2026-2027 and IB Guide 2024-2025; a transfer course searches the whole catalog. Optional takes any number of terms abroad, each with its own program, and gap semesters, each picked from a grid of terms. The Review step reminds students that BUPath is a recommendation to check with their BU academic advisor before registering.
- **Honors in the major:** once a major is chosen, its departmental honors program appears under Optional, with the thesis in the senior year and any honors seminar after its prerequisites.
- **Plan:** one column per term. Drag a course to move it, or press and hold on a phone. A tap opens the course: what it counts toward, the Hub areas it fills and its chance of running each term. Picks for an elective, a choice list or a Hub area offer other courses that count the same way, each with a Swap button. A term abroad names its program and holds courses from the program's own list; each one offers the program's other courses, with what they count toward, to swap in. A program that publishes its course list itself holds slots marked Placeholder at its credit load, ready for the courses you choose there. The summary panel tracks every requirement, and each item under "Still to fit in" opens Courses with that requirement's filters.
- **Finishing sooner:** a plan past four years shows the ways to finish on time, such as summer terms, a fifth course or skipping a gap semester.
- **Progress:** what's done, in progress and still to come, requirement by requirement.
- **Courses:** search the whole catalog or your own courses, filtered by college, department, Hub area, level, usual term and prerequisites.
- **Export:** a Google Sheets or Excel workbook with the plan by term and a Requirements sheet, the same sheets as a PDF ready to print or share, or the schedule as CSV.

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

- **Requirement builder:** every requirement for a college and set of programs, with the right Hub track for first-years and transfers. Setup asks whether a student starts at BU as a first-year or a transfer, and that answer picks the Hub track: BU's 26 requirements or its 10 for transfers. Until the student answers, 32 or more transfer credits from before BU read as a transfer.
- **Bulletin years:** the 2022-23 through 2026-27 Bulletins each have their own programs and university, Hub and college layers, so a student plans under the year they entered. A program missing from the year picked comes from the nearest year that has it, with a note saying which.
- **Audit:** matches courses to requirements so a course that can count twice is used well. Honors in the major shares courses with its major where the department allows it, and keeps its thesis as its own where the department asks for work beyond the major.
- **Offering prediction:** each course's chance of running in a future term, from its schedule since Fall 2022. A Wheelock course shares its history across its SED and WED codes. A course missing from the current Bulletin is marked down, apart from one a current program names. Prerequisites listed only for graduate students leave undergraduates with none, and a prerequisite under SED's code is the WED course.
- **Planner:** fills every term in prerequisite order with about two major courses, one Hub or college course and one elective, keeping Bulletin timing and finishing on time where it fits. Each fall and spring before the last holds the 3, 4 or 5 courses the student picked, pulling a later course forward (up to 4 courses) before adding an elective. With 5 picked, required courses sit 4 to a term and take a fifth only when they need it. A free elective is the first to leave a term past 4 courses, earliest term first: it moves to a term with room, or drops when the degree still reaches 128 credits. A course taken more than once, like lessons and ensembles, keeps each of its terms. An open elective leans toward the major's own department for undergraduate courses, and a course a program times (an honors thesis) keeps its year. A requirement to confirm with an advisor shows BU's own wording for it and a link to the page it comes from. The first-year writing seminar lands in year 1: with only a spring left in that year, it takes WR 120, which runs every term, over a fall-only seminar like EN 120. A numbered pair in one level, like an honors thesis in EN 580 and EN 581, runs part 1 then part 2. CGS students get the two-year core first, and a junior transfer gets two years. CGS Academic Pathways lead into CAS majors and into chosen majors in COM, ENG, CDS, Sargent, Hospitality, Questrom and Wheelock; a plan into another major carries a note to plan it with a CGS advisor. A pathway that names its own science courses takes them in place of CGS NS 201 and NS 202: Introductory Physics for engineering and physics, General Chemistry for chemistry, BI 108 for biology and human physiology, and BI 107 and BI 108 for nutrition. CGS RH 104 and RH 103 meet a degree school's WR 120 and WR 15x courses and prerequisites. An engineering pathway with no prior coursework runs eight semesters after the CGS start, as BU's pathway pages say. A course that would land past the target first tries a term inside it, trading places with a free elective. Prerequisites and requirement options keep to the courses BU lists: "MA 123 and MA 124, or MA 127" plans MA 123 and MA 124 while MA 127 has no course page, and a prerequisite naming only retired courses counts as met. CH 109 and CH 111 meet a CH 101 prerequisite, and a pre-lab like CH 204P sits beside its lecture.
- **ROTC, gap semesters and terms abroad:** Army, Navy and Air Force ROTC courses sit on top of a full load, each in the fall or spring of the year its number gives (MS 301 in the fall of year 3), and stay there. A term can hold up to 18 credits of other courses beside ROTC. ROTC meets at BU, so a term abroad or a gap semester moves a course to the next term it runs at BU, beside that year's course when needed, and the plan says which course moved. Terms past the target fill from the back, so each one before the last stays full time and a fall-only course leaves the final spring for the fall before it.
- **Lessons, ensembles and student teaching:** a requirement for courses that repeat, like applied lessons or a music organization each term up to eight terms, takes one each term until it has its count or credits, and numbered parts of one course take turns (Chamber Music 1 and 2). A term abroad counts one term fewer of lessons and ensembles, since BU asks for them each term in residence, and the London program with the Royal College of Music holds that term's lessons and ensembles itself. Parts of one course (History and Literature of Music 1 and 2) keep their order and their seasons. At Wheelock, student teaching (a licensure practicum for a grade band, like Practicum I MFL 5–12) keeps the final year, and other practica and pre-practica start in year 3. A 500-level course waits past year 1, apart from ROTC and the lessons and ensembles music students take from their first term. These hold even when the plan finishes a term later. A Bulletin note that names its courses ("ME 506 is taken in the first term of senior year") times only those courses. A requirement naming only courses BU's course list leaves out shows as one to confirm with an advisor, in BU's words.
- **Choosing courses:** where a requirement offers a choice, the planner weighs what each option brings with it. A Hub pick counts the prerequisites it pulls in, so PH 100 and EN 120 beat BI 116 with CH 101 for the same units, and a prerequisite chain costs less when its courses also fill the student's own requirements. A prerequisite with options takes the one the student's program names (MA 123 over MA 121 for an engineer). Language students stay on the standard track rather than a heritage speakers' one, and the Integrated Science Experience courses stay with the students in it. An option's odds count only the terms its prerequisite chain can reach, so a CGS Chinese major passes by LC 420, a fall course the language sequence reaches only by the senior spring. A requirement pick the plan could place only at low odds gives way to another option on the list (CH 524 in the spring for BI 513, a fall lab, when a gap semester leaves no senior fall), and so does a pick that would add a term past the target, and so do the picks filling the one term a fall-only capstone needs. Two courses in each other's better season trade terms, and a course off its timing rule or at low odds trades into a term where it fits. Courses due before a term abroad come first in the order they are due. "LC 212 or LC 216" inside a list of courses counts once toward the list. Between options that are otherwise equal, the plan takes the one whose courses run often and in many sections, so a Teaching of Chemistry student takes CH 109 and CH 110 for General Chemistry and a language that runs every term. Options of one prerequisite in one department and level count as one course, so a student with CH 102 skips CH 116. A requirement option naming a course BU has retired (CH 112 after 2025-26) gives way to one BU teaches today, while a course BU still runs (OTP MS 501) stays, and a language requirement stays in one language. American Sign Language 1 to 6 (WED DE 381 to DE 386) runs one course a term from the first year, and a language course that lands a term late trades places to stay back to back. A term abroad counts toward no course's odds at BU, so a French plan picks a course BU teaches on campus over LF 478, taught in Arezzo. A course with a corequisite trades terms too, and CH 550 moves from a fall that rarely runs it to its usual spring.
- **Finishing sooner:** a plan past its target tries summer sessions, a fifth course, staying through a gap semester and AP credit, each planned through. For AP it names the fewest exams from BU's Advanced Credit Guide that bring graduation in, like AP Calculus for MA 123 in Mathematics & Physics, and "Use this" adds that credit to the student's courses before BU.
- **Study abroad:** a fall, spring or summer on any of BU's 161 programs holds the program's credit load in courses from its list: required courses first, then ones that fill the student's major, minor and Hub requirements, then electives. A required language list takes the one course at the student's level, beside every course of a required list that mixes subjects (Madrid Engineering's LS 241, MA 226 and EK 307), and a program whose required courses add up to more than 16 credits holds that load (20 in Madrid). A language major's own courses toward the abroad level count as part of the major. Prerequisites come in earlier terms, and the audit counts the term like any other. Courses that need enrollment in a BU Study Abroad program (LC 312, PO 401) are planned only abroad. A list a program runs in one season (Spring Only Courses) waits for that season, host courses the pages name as equal to a BU course (CAS PY 451 in Geneva) plan as that course, and a language "through the 300-level" is taken at the student's level.
- **Courses a record implies:** a course on the record counts the earlier courses it builds on as done, at 0 credits. A student in fourth-semester Spanish has Spanish 1 to 3, and one who took Calculus III has Calculus I and II, so the plan picks up from there.
- **Checks:** history that doesn't add up before planning, and schedule problems after.

**API:** `POST /api/engine/<op>` for status, programs, transcript import, input checks, audit, credit check, plan, plan checks, offerings, `late-options`, `hub-alternatives`, `elective-alternatives` and `abroad-alternatives`. The catalog loads once per server. An audit takes a few milliseconds and a full plan about a third of a second.

### Transcript reader (`lib/engine/transcript/`)

Reads a BU unofficial transcript as a PDF, web page or pasted text, and returns each course with its term, credits, status and source: BU, AP, IB or transfer. A transfer course with no BU equivalent still counts as elective credit. Grades only set the status and are then dropped. Nothing is stored.

### Course search (`lib/engine/course-search.ts`)

Finds a course from a code, title, nickname or a few words, typos included: "intro micro" finds CAS EC 101 and "vomputer systems" finds CAS CS 210. It's plain counting and edit distance.

- **Index:** built once per server, mapping title and description words to courses, with prefixes and three-letter pieces for typos. Accents, plurals and roman numerals are evened out, so calc 2 matches Calculus II.
- **Matching:** each query word matches a title word exactly, as a prefix, through a short list of abbreviations like "orgo" and "diffeq", or within a few typing errors. Description words count for less.
- **Codes and the Hub:** "ec101", "econ 101" and "comp sci 111" read as codes, and Hub names like "qr2" or "social inquiry" pick courses that carry the unit.
- **Summer and abroad codes:** BU lists a summer section as its own code, such as CAS CH 101S, and many abroad sections with an E. Search shows these under the home course, which picks up the summers they ran, so the summer filter finds CAS CH 101. The course page reads "Runs in summer as CAS CH 101S". Typing the full code, or a requirement that names it, still brings up the lettered code.
- **Ranking:** exact code, then whole title, then phrase, then every word in the title, then description matches. Ties go to current Bulletin courses that ran lately with many sections.
- **Filters:** `POST /api/courses` takes `school`, `dept`, `hub`, `level`, `season`, `open`, `only` and `need`, the last one a requirement's own courses and patterns. Filters work with or without a query.
- **Speed:** a few milliseconds a query across about 16,500 courses.

The word lists live in `lib/engine/course-search-terms.ts`, and `lib/engine/__tests__/course-search.real.test.ts` runs 61 student queries against the real catalog.

Full details: [lib/engine/README.md](lib/engine/README.md) · [lib/engine/transcript/README.md](lib/engine/transcript/README.md)

### Tests

```bash
npm test
```

The speed check, a CAS double major with a minor timed against its targets (a full plan under half a second), runs on its own:

```bash
npm run bench
```

`lib/engine/__tests__/older-bulletins.real.test.ts` checks that each older Bulletin year resolves its own programs and layers, and plans 40 majors across schools from every year.

The browser tests in `e2e/` walk through the main flows in Playwright: a new student's plan, five courses a semester, a major with a minor, moving a course, a returning visit, Start over, Progress, Courses, all three exports, every study abroad program, honors in the major and a plan under an older Bulletin.

```bash
npm run e2e
```

That builds the app and serves it on port 3210. To test a server that's already running, set `E2E_BASE_URL=http://localhost:3000`.

## Deploying

On Vercel, BUPath reads its catalog from Supabase. The catalog is already loaded into the Supabase project from the package in `bupath-data/supabase-upload` (its README walks through a fresh load).

**Before deploying, add these two values** to the Vercel project under Settings → Environment Variables:

```
BUPATH_SUPABASE_URL=<the project URL>
BUPATH_SUPABASE_KEY=<the publishable key>
```

The project URL and the publishable key (it starts with `sb_publishable_`) are under Project Settings → API Keys in Supabase. Running locally, the same two lines go in `.env.local`, which git leaves out of every commit, so each place that runs BUPath gets the values set on its own.

`npm run build` is the build command, and the app needs no other settings. The build reads the program list and the study abroad list once and saves them with the app, so both open at once; Next.js refreshes it daily. The rest of the catalog starts loading when the setup page opens, reading the section totals from `course_offering_totals`, so it is ready by the time the plan is built.
