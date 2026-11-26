/* The BU catalog BUPath plans with: courses, programs, BU Hub areas and terms. */

export type Course = { title: string; credits: number; hub: string[]; prereq?: string };
export type Requirement = { name: string; rule: string; need: number; options: string[] };
export type Program = {
  id: string; name: string; kind: "Major" | "Minor"; degree?: string; college: string; share?: number; items: Requirement[];
};
export type Term = { name: string; year: number; pre?: boolean; summer?: boolean; abroad?: string };

export const CREDITS_TO_GRADUATE = 128;
export const PRE = "Before BU";
export const RAIL = "To place";

const C = (title: string, hub: string[] = [], prereq?: string, credits = 4): Course => ({ title, credits, hub, prereq });

export const CATALOG: Record<string, Course> = {
  /* Computer Science */
  "CAS CS 111": C("Introduction to Computer Science 1", ["Quantitative Reasoning II", "Creativity/Innovation"]),
  "CAS CS 112": C("Introduction to Computer Science 2", ["Creativity/Innovation"], "CAS CS 111"),
  "CAS CS 131": C("Combinatoric Structures", ["Quantitative Reasoning II", "Critical Thinking"]),
  "CAS CS 132": C("Geometric Algorithms", ["Quantitative Reasoning II"]),
  "CAS CS 210": C("Computer Systems", [], "CAS CS 112"),
  "CAS CS 237": C("Probability in Computing", [], "CAS CS 131"),
  "CAS CS 320": C("Concepts of Programming Languages", [], "CAS CS 210"),
  "CAS CS 330": C("Introduction to Analysis of Algorithms", [], "CAS CS 131"),
  "CAS CS 350": C("Fundamentals of Computing Systems", ["Teamwork/Collaboration"], "CAS CS 210"),
  "CAS CS 351": C("Distributed Systems", [], "CAS CS 350"),
  "CAS CS 357": C("Introduction to Information Security", [], "CAS CS 210"),
  "CAS CS 391": C("Special Topics in Computer Science", [], "CAS CS 112"),
  "CAS CS 411": C("Software Engineering", ["Oral and/or Signed Communication", "Teamwork/Collaboration"], "CAS CS 112"),
  "CAS CS 440": C("Introduction to Artificial Intelligence", ["Writing-Intensive Course"], "CAS CS 112"),
  "CAS CS 460": C("Introduction to Database Systems", [], "CAS CS 112"),
  "CAS CS 480": C("Introduction to Computer Graphics", ["Digital/Multimedia Expression"], "CAS CS 112"),
  "CAS CS 506": C("Tools for Data Science", [], "CAS CS 112"),
  "CAS CS 542": C("Principles of Machine Learning", [], "CAS CS 237"),
  /* Mathematics */
  "CAS MA 123": C("Calculus I", ["Quantitative Reasoning I"]),
  "CAS MA 124": C("Calculus II", ["Quantitative Reasoning I"], "CAS MA 123"),
  "CAS MA 213": C("Basic Statistics and Probability", ["Quantitative Reasoning I"]),
  "CAS MA 225": C("Multivariate Calculus", [], "CAS MA 124"),
  "CAS MA 226": C("Differential Equations", [], "CAS MA 124"),
  "CAS MA 242": C("Linear Algebra", ["Quantitative Reasoning II"]),
  "CAS MA 293": C("Discrete Mathematics", ["Critical Thinking"]),
  "CAS MA 341": C("Elementary Number Theory", [], "CAS MA 293"),
  "CAS MA 412": C("Advanced Calculus", [], "CAS MA 225"),
  "CAS MA 425": C("Complex Variables", [], "CAS MA 225"),
  "CAS MA 541": C("Modern Algebra", [], "CAS MA 242"),
  "CAS MA 581": C("Probability", [], "CAS MA 225"),
  "CAS MA 582": C("Mathematical Statistics", [], "CAS MA 581"),
  /* Economics */
  "CAS EC 101": C("Introductory Microeconomics", ["Social Inquiry I"]),
  "CAS EC 102": C("Introductory Macroeconomics", ["Social Inquiry II"]),
  "CAS EC 201": C("Intermediate Microeconomics", [], "CAS EC 101"),
  "CAS EC 202": C("Intermediate Macroeconomics", [], "CAS EC 102"),
  "CAS EC 203": C("Empirical Economics 1", ["Quantitative Reasoning II"], "CAS MA 123"),
  "CAS EC 204": C("Empirical Economics 2", ["Research and Information Literacy"], "CAS EC 203"),
  "CAS EC 320": C("Industrial Organization", [], "CAS EC 201"),
  "CAS EC 341": C("Labor Economics", [], "CAS EC 201"),
  "CAS EC 361": C("Economics of Developing Countries", ["Global Citizenship"], "CAS EC 201"),
  "CAS EC 391": C("International Trade", [], "CAS EC 201"),
  /* Psychology */
  "CAS PS 101": C("General Psychology", ["Scientific Inquiry I", "Social Inquiry I"]),
  "CAS PS 211": C("Introduction to Experimental Psychology", ["Research and Information Literacy", "Quantitative Reasoning II"], "CAS PS 101"),
  "CAS PS 231": C("Physiological Psychology", ["Scientific Inquiry II"], "CAS PS 101"),
  "CAS PS 234": C("Psychology of Thinking", [], "CAS PS 101"),
  "CAS PS 241": C("Developmental Psychology", ["Social Inquiry II"], "CAS PS 101"),
  "CAS PS 251": C("Psychology of Personality", [], "CAS PS 101"),
  "CAS PS 261": C("Social Psychology", ["Social Inquiry II", "The Individual in Community"], "CAS PS 101"),
  "CAS PS 333": C("Drugs and Behavior", [], "CAS PS 231"),
  "CAS PS 336": C("Cognitive Neuroscience", [], "CAS PS 231"),
  "CAS PS 371": C("Abnormal Psychology", [], "CAS PS 101"),
  /* Biology and Chemistry */
  "CAS BI 107": C("Biology 1", ["Scientific Inquiry I", "Teamwork/Collaboration"]),
  "CAS BI 108": C("Biology 2", ["Scientific Inquiry II", "Critical Thinking"], "CAS BI 107"),
  "CAS BI 203": C("Cell Biology", [], "CAS BI 108"),
  "CAS BI 206": C("Genetics", [], "CAS BI 108"),
  "CAS BI 303": C("Evolutionary Ecology", [], "CAS BI 108"),
  "CAS BI 315": C("Systems Physiology", [], "CAS BI 203"),
  "CAS BI 325": C("Principles of Neuroscience", [], "CAS BI 108"),
  "CAS BI 421": C("Biochemistry", [], "CAS CH 203"),
  "CAS CH 101": C("General Chemistry 1", ["Scientific Inquiry I"]),
  "CAS CH 102": C("General Chemistry 2", ["Scientific Inquiry II"], "CAS CH 101"),
  "CAS CH 203": C("Organic Chemistry 1", [], "CAS CH 102"),
  "CAS CH 204": C("Organic Chemistry 2", [], "CAS CH 203"),
  /* Philosophy */
  "CAS PH 100": C("Introduction to Philosophy", ["Philosophical Inquiry", "Critical Thinking"]),
  "CAS PH 150": C("Introduction to Ethics", ["Ethical Reasoning", "Philosophical Inquiry"]),
  "CAS PH 160": C("Reasoning and Argumentation", ["Critical Thinking"]),
  "CAS PH 248": C("Existentialism", ["Philosophical Inquiry"]),
  "CAS PH 310": C("History of Ancient Philosophy", ["Historical Consciousness"], "CAS PH 100"),
  "CAS PH 350": C("Philosophy of Mind", [], "CAS PH 100"),
  "CAS PH 360": C("Symbolic Logic", ["Quantitative Reasoning II"]),
  "CAS PH 414": C("Topics in Ethics", ["Writing-Intensive Course", "Ethical Reasoning"], "CAS PH 150"),
  /* Writing, arts, history, languages and more */
  "CAS WR 120": C("First-Year Writing Seminar", ["First-Year Writing Seminar", "Critical Thinking"]),
  "CAS WR 150": C("Writing, Research, and Inquiry", ["Writing, Research, and Inquiry", "Research and Information Literacy"], "CAS WR 120"),
  "CAS AH 111": C("Art and Architecture", ["Aesthetic Exploration", "Historical Consciousness"]),
  "CAS AH 347": C("Art of Madrid", ["Aesthetic Exploration"]),
  "CAS HI 151": C("The Making of the Modern World", ["Historical Consciousness", "Global Citizenship"]),
  "CAS LS 211": C("Intermediate Spanish", ["Global Citizenship", "The Individual in Community"]),
  "CAS LS 350": C("Spanish Society Today", ["Writing-Intensive Course"]),
  "CAS SO 100": C("Principles of Sociology", ["Social Inquiry I", "The Individual in Community"]),
  "CAS AN 101": C("Introduction to Cultural Anthropology", ["Social Inquiry I", "Global Citizenship"]),
  "CAS AS 101": C("The Solar System", ["Scientific Inquiry I", "Quantitative Reasoning I"]),
  "CAS EE 100": C("Environmental Earth Science", ["Scientific Inquiry I"]),
  "CAS PY 105": C("Elementary Physics", ["Scientific Inquiry II", "Quantitative Reasoning I"]),
  "CAS EN 120": C("Topics in Literature", ["Aesthetic Exploration", "Writing-Intensive Course"]),
  "CAS MU 101": C("Fundamentals of Music", ["Aesthetic Exploration", "Creativity/Innovation"]),
  "CAS PO 141": C("Introduction to Public Policy", ["Social Inquiry II", "Ethical Reasoning"]),
  "COM FT 201": C("Screen Language", ["Digital/Multimedia Expression", "Aesthetic Exploration"]),
  "COM CM 215": C("Public Speaking", ["Oral and/or Signed Communication"]),
};

const R = (name: string, rule: string, need: number, options: string[]): Requirement => ({ name, rule, need, options });
const CAS = "College of Arts & Sciences";

export const PROGRAMS: Program[] = [
  { id: "cs-major", name: "Computer Science", kind: "Major", degree: "Bachelor of Arts", college: CAS, items: [
    R("Intro sequence", "All of 2", 2, ["CAS CS 111", "CAS CS 112"]),
    R("Core", "All of 3", 3, ["CAS CS 131", "CAS CS 210", "CAS CS 330"]),
    R("Systems", "Choose 2", 2, ["CAS CS 350", "CAS CS 351", "CAS CS 357", "CAS CS 320"]),
    R("Math core", "All of 2", 2, ["CAS CS 237", "CAS MA 242"]),
    R("Electives", "16 credits, CS 300 and up", 4, ["CAS CS 391", "CAS CS 411", "CAS CS 440", "CAS CS 460", "CAS CS 480", "CAS CS 506", "CAS CS 542"]),
  ] },
  { id: "ma-major", name: "Mathematics", kind: "Major", degree: "Bachelor of Arts", college: CAS, items: [
    R("Calculus", "All of 3", 3, ["CAS MA 123", "CAS MA 124", "CAS MA 225"]),
    R("Foundations", "All of 3", 3, ["CAS MA 226", "CAS MA 242", "CAS MA 293"]),
    R("Analysis and algebra", "All of 2", 2, ["CAS MA 412", "CAS MA 541"]),
    R("Electives", "Choose 3, MA 300 and up", 3, ["CAS MA 341", "CAS MA 425", "CAS MA 581", "CAS MA 582"]),
  ] },
  { id: "ec-major", name: "Economics", kind: "Major", degree: "Bachelor of Arts", college: CAS, items: [
    R("Principles", "All of 2", 2, ["CAS EC 101", "CAS EC 102"]),
    R("Intermediate theory", "All of 2", 2, ["CAS EC 201", "CAS EC 202"]),
    R("Empirical economics", "All of 2", 2, ["CAS EC 203", "CAS EC 204"]),
    R("Calculus", "Choose 1", 1, ["CAS MA 123"]),
    R("Electives", "Choose 4, EC 300 and up", 4, ["CAS EC 320", "CAS EC 341", "CAS EC 361", "CAS EC 391"]),
  ] },
  { id: "ps-major", name: "Psychology", kind: "Major", degree: "Bachelor of Arts", college: CAS, items: [
    R("Foundations", "All of 2", 2, ["CAS PS 101", "CAS PS 211"]),
    R("Statistics", "Choose 1", 1, ["CAS MA 213"]),
    R("Core areas", "Choose 4", 4, ["CAS PS 231", "CAS PS 234", "CAS PS 241", "CAS PS 251", "CAS PS 261"]),
    R("Advanced", "Choose 2, PS 300 and up", 2, ["CAS PS 333", "CAS PS 336", "CAS PS 371"]),
  ] },
  { id: "bi-major", name: "Biology", kind: "Major", degree: "Bachelor of Arts", college: CAS, items: [
    R("Introductory biology", "All of 2", 2, ["CAS BI 107", "CAS BI 108"]),
    R("Chemistry", "All of 3", 3, ["CAS CH 101", "CAS CH 102", "CAS CH 203"]),
    R("Core", "All of 2", 2, ["CAS BI 203", "CAS BI 206"]),
    R("Electives", "Choose 3, BI 300 and up", 3, ["CAS BI 303", "CAS BI 315", "CAS BI 325", "CAS BI 421"]),
    R("Math", "Choose 1", 1, ["CAS MA 123", "CAS MA 213"]),
  ] },
  { id: "ph-major", name: "Philosophy", kind: "Major", degree: "Bachelor of Arts", college: CAS, items: [
    R("Introductions", "All of 2", 2, ["CAS PH 100", "CAS PH 150"]),
    R("Logic", "Choose 1", 1, ["CAS PH 160", "CAS PH 360"]),
    R("History of philosophy", "Choose 1", 1, ["CAS PH 310"]),
    R("Upper level", "Choose 4", 4, ["CAS PH 248", "CAS PH 350", "CAS PH 360", "CAS PH 414"]),
  ] },
  { id: "ma-minor", name: "Mathematics", kind: "Minor", college: CAS, share: 2, items: [
    R("Required", "All of 2", 2, ["CAS MA 225", "CAS MA 242"]),
    R("Electives", "Choose 2, MA 300 and up", 2, ["CAS MA 341", "CAS MA 412", "CAS MA 581"]),
  ] },
  { id: "cs-minor", name: "Computer Science", kind: "Minor", college: CAS, share: 2, items: [
    R("Intro sequence", "All of 2", 2, ["CAS CS 111", "CAS CS 112"]),
    R("Core", "Choose 2", 2, ["CAS CS 131", "CAS CS 210", "CAS CS 330"]),
    R("Elective", "Choose 1, CS 300 and up", 1, ["CAS CS 411", "CAS CS 440", "CAS CS 460", "CAS CS 506"]),
  ] },
  { id: "ec-minor", name: "Economics", kind: "Minor", college: CAS, share: 2, items: [
    R("Principles", "All of 2", 2, ["CAS EC 101", "CAS EC 102"]),
    R("Intermediate", "Choose 1", 1, ["CAS EC 201", "CAS EC 202"]),
    R("Electives", "Choose 2, EC 300 and up", 2, ["CAS EC 320", "CAS EC 341", "CAS EC 361", "CAS EC 391"]),
  ] },
  { id: "ps-minor", name: "Psychology", kind: "Minor", college: CAS, share: 2, items: [
    R("Foundation", "All of 1", 1, ["CAS PS 101"]),
    R("Core areas", "Choose 3", 3, ["CAS PS 231", "CAS PS 234", "CAS PS 241", "CAS PS 251", "CAS PS 261"]),
    R("Advanced", "Choose 1", 1, ["CAS PS 333", "CAS PS 336", "CAS PS 371"]),
  ] },
  { id: "ph-minor", name: "Philosophy", kind: "Minor", college: CAS, share: 2, items: [
    R("Introduction", "Choose 1", 1, ["CAS PH 100", "CAS PH 150"]),
    R("Courses", "Choose 4", 4, ["CAS PH 160", "CAS PH 248", "CAS PH 310", "CAS PH 350", "CAS PH 414"]),
  ] },
];

export const programById = (id: string) => PROGRAMS.find((p) => p.id === id);

export const HUB: [group: string, areas: [area: string, units: number][]][] = [
  ["Philosophical, Aesthetic, and Historical Interpretation", [["Philosophical Inquiry", 1], ["Aesthetic Exploration", 1], ["Historical Consciousness", 1]]],
  ["Scientific and Social Inquiry", [["Scientific Inquiry I", 1], ["Scientific Inquiry II", 1], ["Social Inquiry I", 1], ["Social Inquiry II", 1]]],
  ["Quantitative Reasoning", [["Quantitative Reasoning I", 1], ["Quantitative Reasoning II", 1]]],
  ["Diversity, Civic Engagement, and Global Citizenship", [["The Individual in Community", 1], ["Global Citizenship", 1], ["Ethical Reasoning", 1]]],
  ["Communication", [["First-Year Writing Seminar", 1], ["Writing, Research, and Inquiry", 1], ["Writing-Intensive Course", 2], ["Oral and/or Signed Communication", 1], ["Digital/Multimedia Expression", 1]]],
  ["Intellectual Toolkit", [["Critical Thinking", 2], ["Research and Information Literacy", 2], ["Teamwork/Collaboration", 2], ["Creativity/Innovation", 2]]],
];
export const HUB_AREAS = HUB.flatMap(([, a]) => a);

export type Honors = { id: string; name: string; sub: string; items: [string, string, number][] };
export function honorsFor(programIds: string[]): Honors[] {
  const majors = programIds.map(programById).filter((p): p is Program => p?.kind === "Major");
  return [
    { id: "khc", name: "Kilachand Honors College", sub: "Honors seminars in place of most BU Hub courses", items: [["Honors seminars", "One each term", 4], ["Keystone project", "Senior year, two terms", 2]] },
    ...majors.map((m) => ({ id: `hon-${m.id}`, name: `Honors in ${m.name}`, sub: "A senior thesis with a faculty advisor", items: [["Major GPA", "3.50 or higher", 1], ["Senior thesis", "Fall and spring of senior year", 2]] as [string, string, number][] })),
  ];
}

export const COLLEGES = [CAS];
export const CATALOG_YEARS = ["2026–2027", "2025–2026", "2024–2025", "2023–2024"];
export const CITIES = ["London", "Madrid", "Paris", "Sydney"];

/* ---------- terms ---------- */
type Season = "Spring" | "Summer" | "Fall";
const parse = (name: string): [Season, number] => { const [s, y] = name.split(" "); return [s as Season, Number(y)]; };
const next = ([s, y]: [Season, number]): [Season, number] => (s === "Fall" ? ["Spring", y + 1] : s === "Spring" ? ["Summer", y] : ["Fall", y]);
const academicYear = ([s, y]: [Season, number]) => (s === "Fall" ? y : y - 1);

export function startOptions(now: Date): string[] {
  const y = now.getFullYear(), out: string[] = [];
  for (let k = y - 4; k <= y + 1; k++) out.push(`Spring ${k}`, `Fall ${k}`);
  return out;
}
export function finishOptions(start: string): string[] {
  const [, y] = parse(start), out: string[] = [];
  for (let k = y + 2; k <= y + 6; k++) out.push(`May ${k}`, `December ${k}`);
  return out;
}
export const catalogFor = (start: string) => {
  const [s, y] = start.split(" "), ay = s === "Fall" ? Number(y) : Number(y) - 1;
  const v = `${ay}–${ay + 1}`;
  return CATALOG_YEARS.includes(v) ? v : CATALOG_YEARS[0];
};
export const defaultFinish = (start: string) => { const [s, y] = parse(start); return s === "Fall" ? `May ${y + 4}` : `December ${y + 3}`; };
const finishTerm = (finish: string) => { const [m, y] = finish.split(" "); return m === "May" ? `Spring ${y}` : `Fall ${y}`; };

/** Every term from the first one through graduation, with a summer after each spring but the last. */
export function termsFor(start: string, finish: string, abroad?: { term: string; city: string } | null): Term[] {
  const out: Term[] = [{ name: PRE, year: 0, pre: true }];
  const last = finishTerm(finish), ay0 = academicYear(parse(start));
  let t = parse(start);
  for (let guard = 0; guard < 40; guard++) {
    const name = `${t[0]} ${t[1]}`;
    if (t[0] === "Summer" && out.some((x) => x.name === last)) break;
    out.push({ name, year: academicYear(t) - ay0 + 1, summer: t[0] === "Summer" || undefined, abroad: abroad?.term === name ? abroad.city : undefined });
    if (name === last) break;
    t = next(t);
  }
  return out;
}

export const yearLabel = (terms: Term[], year: number) => {
  const t = terms.find((x) => x.year === year && !x.pre);
  if (!t) return "";
  const ay = academicYear(parse(t.name));
  return `${ay}–${String((ay + 1) % 100).padStart(2, "0")}`;
};

export function termForDate(d: Date): string {
  const m = d.getMonth(), y = d.getFullYear();
  return m <= 4 ? `Spring ${y}` : m <= 7 ? `Summer ${y}` : `Fall ${y}`;
}
export const termIndex = (name: string) => { const [s, y] = parse(name); return y * 3 + (s === "Spring" ? 0 : s === "Summer" ? 1 : 2); };

export function searchCatalog(q: string, codes = Object.keys(CATALOG)): string[] {
  const n = q.trim().toLowerCase().replace(/\s+/g, " ");
  if (!n) return codes;
  return codes.filter((k) => k.toLowerCase().includes(n) || k.slice(4).toLowerCase().includes(n) || CATALOG[k].title.toLowerCase().includes(n) || CATALOG[k].hub.some((h) => h.toLowerCase().includes(n)));
}
