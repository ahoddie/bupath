## BU Path

## Getting Started

First, run the development server:

```bash
npm install 
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

## Backend

Two server-side parts so far, both plain TypeScript with no AI. The same input always gives the same output. Neither is wired to the UI yet.

```mermaid
flowchart LR
  T[/Transcript/] --> TR[Transcript reader]
  TR --> H[(Course history)]
  D[(Catalog data)] --> AU[Audit]
  H --> AU
  AU --> CC{Credit check}
  CC -->|fits or confirmed| PL[Planner]
  D --> OF[Offering prediction]
  OF --> PL
  PL --> P[(Plan)]
  P --> VA[Schedule checks]
```

### Engine (`lib/engine/`)

- **Audit:** matches a student's courses to every requirement (university, HUB, college, majors, minors, special programs) and reports what's done, planned and missing. It uses an optimal assignment so courses that can count twice are used well.
- **Credit check:** compares the credits the chosen programs need with the room left before the graduation target, and flags plans that won't fit.
- **Offering prediction:** a statistical model of each course's schedule history since Fall 2022 that gives the chance it runs in a future term, with a confidence level. It's calibrated and tested against past terms.
- **Planner:** builds a semester-by-semester plan in prerequisite order, within the credit limits, in terms where courses are likely to run.
- **Schedule checks:** lists problems in a plan, such as prerequisite order, credit load, unlikely terms, missing requirements and graduating late.

Pacing rules are in progress: year timing such as the writing seminar in year 1, and the per-term course mix.

### Transcript reader (`lib/engine/transcript/`)

Reads a BU unofficial transcript (PDF, web version or pasted text) and returns each course with its term, credits, status and source (BU, AP or transfer), plus suggested programs. Grades only set the status and are thrown away. The transcript is never stored, and personal details are left out.

Full details: [lib/engine/README.md](lib/engine/README.md) · [lib/engine/transcript/README.md](lib/engine/transcript/README.md)

### Tests

```bash
npm test
```
