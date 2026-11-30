/* Display names for codes the engine and catalog use. Names only: no rules live here. */

export const SCHOOLS: Record<string, { name: string; short: string }> = {
  cas: { name: "College of Arts & Sciences", short: "CAS" },
  cds: { name: "Faculty of Computing & Data Sciences", short: "CDS" },
  cfa: { name: "College of Fine Arts", short: "CFA" },
  cgs: { name: "College of General Studies", short: "CGS" },
  com: { name: "College of Communication", short: "COM" },
  eng: { name: "College of Engineering", short: "ENG" },
  khc: { name: "Kilachand Honors College", short: "KHC" },
  met: { name: "Metropolitan College", short: "MET" },
  questrom: { name: "Questrom School of Business", short: "Questrom" },
  rotc: { name: "Reserve Officers' Training Corps", short: "ROTC" },
  sar: { name: "Sargent College of Health & Rehabilitation Sciences", short: "Sargent" },
  sha: { name: "School of Hospitality Administration", short: "SHA" },
  wheelock: { name: "Wheelock College of Education & Human Development", short: "Wheelock" },
};

export const schoolName = (id: string) => SCHOOLS[id]?.name ?? id.toUpperCase();
export const schoolShort = (id: string) => SCHOOLS[id]?.short ?? id.toUpperCase();

/** BU Hub units by code, grouped the way the BU Hub groups them. */
export const HUB_GROUPS: [group: string, units: [code: string, name: string][]][] = [
  ["Philosophical, Aesthetic, and Historical Interpretation", [["PLM", "Philosophical Inquiry and Life’s Meanings"], ["AEX", "Aesthetic Exploration"], ["HCO", "Historical Consciousness"]]],
  ["Scientific and Social Inquiry", [["SI1", "Scientific Inquiry I"], ["SI2", "Scientific Inquiry II"], ["SO1", "Social Inquiry I"], ["SO2", "Social Inquiry II"]]],
  ["Quantitative Reasoning", [["QR1", "Quantitative Reasoning I"], ["QR2", "Quantitative Reasoning II"]]],
  ["Diversity, Civic Engagement, and Global Citizenship", [["IIC", "The Individual in Community"], ["GCI", "Global Citizenship and Intercultural Literacy"], ["ETR", "Ethical Reasoning"]]],
  ["Communication", [["FYW", "First-Year Writing Seminar"], ["WRI", "Writing, Research, and Inquiry"], ["WIN", "Writing-Intensive Course"], ["OSC", "Oral and/or Signed Communication"], ["DME", "Digital/Multimedia Expression"]]],
  ["Intellectual Toolkit", [["CRT", "Critical Thinking"], ["RIL", "Research and Information Literacy"], ["TWC", "Teamwork/Collaboration"], ["CRI", "Creativity/Innovation"]]],
];
export const HUB_NAMES: Record<string, string> = Object.fromEntries(HUB_GROUPS.flatMap(([, u]) => u));
export const hubName = (code: string) => HUB_NAMES[code] ?? code;

export const KIND_LABEL: Record<string, string> = {
  major: "Major", minor: "Minor", concentration: "Concentration", specialization: "Specialization",
  honors: "Honors", accelerated: "Bachelor’s to master’s", special: "Special program",
};

export const LAYER_LABEL: Record<string, string> = {
  university: "BU", hub: "BU Hub", college: "College", major: "Major", minor: "Minor", special: "Honors",
};

/** "BA in Economics" -> "Economics"; "Minor in Economics" -> "Economics". Display only. */
export function shortProgramName(name: string): string {
  return name
    .replace(/^(BA|BS|BSBA|BFA|BM|BLS|BAS)\s+in\s+/i, "")
    .replace(/^(Bachelor of [A-Za-z ]+?|Minor)\s+in\s+/i, "")
    // "Finance Concentration (Bachelor of Science in Business Administration (BSBA))" -> "Finance Concentration"
    .replace(/\s*\((?:Bachelor|BA|BS|BSBA|BFA|BM)\b[^()]*(?:\([^()]*\)[^()]*)*\)\s*$/, "")
    .replace(/^the\s+(?=[A-Z])/, "")
    .trim();
}
