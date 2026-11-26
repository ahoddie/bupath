/* The transcript a demo upload fills in. Reading a real transcript file comes later. */
import { CATALOG, PRE } from "./catalog";
import type { Entry } from "./generate";

const E = (code: string, term: string, grade?: string): Entry => ({ code, title: CATALOG[code].title, credits: CATALOG[code].credits, term, grade });

export const SAMPLE_TRANSCRIPT: Entry[] = [
  E("CAS MA 123", PRE, "T"), E("CAS MA 124", PRE, "T"),
  E("CAS CS 111", "Fall 2025", "A"), E("CAS WR 120", "Fall 2025", "A-"), E("CAS PH 100", "Fall 2025", "B+"), E("CAS EC 101", "Fall 2025", "A"),
  E("CAS CS 112", "Spring 2026", "A-"), E("CAS CS 131", "Spring 2026", "B+"), E("CAS WR 150", "Spring 2026", "A"), E("CAS MA 225", "Spring 2026", "B"),
  E("CAS CS 210", "Fall 2026", "IP"), E("CAS CS 237", "Fall 2026", "IP"), E("CAS MA 242", "Fall 2026", "IP"), E("CAS AH 111", "Fall 2026", "IP"),
];
