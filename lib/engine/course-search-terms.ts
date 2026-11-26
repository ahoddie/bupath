/**
 * Hand-made word lists for course search: department names and nicknames,
 * school names, abbreviations a prefix cannot reach, and BU Hub names.
 * Prefixes ("intro", "calc", "psych") work on their own; these lists only
 * cover what prefixes and typo matching miss.
 *
 * Every phrase here is written plainly; course-search.ts normalizes it the
 * same way it normalizes titles and queries.
 */

/** Department names and nicknames -> department codes. "CAS EC" names one school; "EC" any school. */
export const DEPT_ALIASES: Record<string, string[]> = {
  // College of Arts & Sciences
  "african american studies": ["CAS AA"], "black studies": ["CAS AA"], "african american": ["CAS AA"],
  "art history": ["CAS AH"], "history of art": ["CAS AH"], "arthist": ["CAS AH"],
  "american studies": ["CAS AM"],
  anthropology: ["CAS AN"], anthro: ["CAS AN"],
  archaeology: ["CAS AR"], archeology: ["CAS AR"], archaeo: ["CAS AR"],
  astronomy: ["CAS AS"], astro: ["CAS AS"],
  biochemistry: ["CAS BB", "CAS CH"], "biochem": ["CAS BB", "CAS CH"], bmb: ["CAS BB"],
  biology: ["CAS BI"], bio: ["CAS BI"],
  "core curriculum": ["CAS CC"], core: ["CAS CC"],
  chemistry: ["CAS CH"], chem: ["CAS CH"],
  cinema: ["CAS CI"], "film studies": ["CAS CI"], "cinema and media studies": ["CAS CI"],
  classics: ["CAS CL"], classical: ["CAS CL"], latin: ["CAS CL"], "ancient greek": ["CAS CL"],
  "computer science": ["CAS CS", "MET CS"], "comp sci": ["CAS CS"], compsci: ["CAS CS"], cs: ["CAS CS"],
  economics: ["CAS EC"], econ: ["CAS EC"], eco: ["CAS EC"],
  "earth and environment": ["CAS EE"], "earth science": ["CAS EE"], environment: ["CAS EE"], "environmental science": ["CAS EE"], geology: ["CAS EE"], geography: ["CAS EE"],
  english: ["CAS EN"], literature: ["CAS EN", "CAS XL"],
  history: ["CAS HI"], hist: ["CAS HI"],
  "international relations": ["CAS IR"], ir: ["CAS IR"], "global affairs": ["CAS IR"],
  "jewish studies": ["CAS JS"],
  chinese: ["CAS LC"], mandarin: ["CAS LC"],
  "african languages": ["CAS LD", "CAS LE", "CAS LW"], swahili: ["CAS LE"], zulu: ["CAS LD"], wolof: ["CAS LW"],
  french: ["CAS LF"], german: ["CAS LG"], hebrew: ["CAS LH"], italian: ["CAS LI"], japanese: ["CAS LJ"], korean: ["CAS LK"],
  hindi: ["CAS LN"], urdu: ["CAS LN"], portuguese: ["CAS LP"], russian: ["CAS LR"], spanish: ["CAS LS"], turkish: ["CAS LT"],
  arabic: ["CAS LY"], persian: ["CAS LZ"], farsi: ["CAS LZ"], "modern greek": ["CAS CG"],
  linguistics: ["CAS LX"], ling: ["CAS LX"],
  mathematics: ["CAS MA"], math: ["CAS MA"], maths: ["CAS MA"], statistics: ["CAS MA"], stats: ["CAS MA"],
  "marine science": ["CAS MR"], "marine biology": ["CAS MR", "CAS BI"],
  neuroscience: ["CAS NE"], neuro: ["CAS NE"],
  philosophy: ["CAS PH"], phil: ["CAS PH"], philo: ["CAS PH"],
  "political science": ["CAS PO"], "poli sci": ["CAS PO"], polisci: ["CAS PO"], politics: ["CAS PO"], government: ["CAS PO"], gov: ["CAS PO"],
  psychology: ["CAS PS"], psych: ["CAS PS"], psy: ["CAS PS"],
  physics: ["CAS PY"], phys: ["CAS PY"],
  religion: ["CAS RN"], "religious studies": ["CAS RN"],
  sociology: ["CAS SO"], soc: ["CAS SO"],
  translation: ["CAS TL"],
  writing: ["CAS WR"], "writing program": ["CAS WR"], rhetoric: ["CAS WR", "CGS RH"],
  "women's studies": ["CAS WS"], "gender studies": ["CAS WS"], wgs: ["CAS WS"], "women gender and sexuality studies": ["CAS WS"],
  "comparative literature": ["CAS XL"], "comp lit": ["CAS XL"], complit: ["CAS XL"],
  // Computing & Data Sciences
  "data science": ["CDS DS"], ds: ["CDS DS"],
  // Engineering
  "electrical engineering": ["ENG EC"], "computer engineering": ["ENG EC"], ece: ["ENG EC"], ee: ["ENG EC"],
  "biomedical engineering": ["ENG BE"], bme: ["ENG BE"],
  "mechanical engineering": ["ENG ME"], "mech e": ["ENG ME"], meche: ["ENG ME"],
  "materials science": ["ENG MS"], "systems engineering": ["ENG SE"],
  engineering: ["ENG EK"], "engineering core": ["ENG EK"],
  // Communication
  communication: ["COM CM", "COM CO"], comm: ["COM CM", "COM CO"],
  "film and television": ["COM FT"], film: ["COM FT", "CAS CI"], tv: ["COM FT"], television: ["COM FT"],
  journalism: ["COM JO"], "emerging media": ["COM EM"], advertising: ["COM CM"], "public relations": ["COM CM"], pr: ["COM CM"],
  // Questrom
  accounting: ["QST AC"], "business analytics": ["QST BA"], finance: ["QST FE"], "information systems": ["QST IS"],
  marketing: ["QST MK"], "organizational behavior": ["QST MO"], "operations management": ["QST OM"], operations: ["QST OM"],
  "strategy and innovation": ["QST SI"], strategy: ["QST SI"], entrepreneurship: ["QST SI"], "business law": ["QST LA"],
  "quantitative methods": ["QST QM"], "health management": ["QST HM"], business: ["QST SM", "QST SI", "QST MO"],
  // Sargent
  "health science": ["SAR HS"], "health sciences": ["SAR HS"], nutrition: ["SAR HS"], "occupational therapy": ["SAR OT"],
  "physical therapy": ["SAR PT"], "speech language": ["SAR SH"], "speech language and hearing": ["SAR SH"],
  // Fine Arts
  music: ["CFA MU", "CFA MH", "CFA MT", "CFA ML"], "music theory": ["CFA MT"], "music history": ["CFA MH"],
  theatre: ["CFA TH"], theater: ["CFA TH"], drama: ["CFA TH"], "studio art": ["CFA AR"], art: ["CFA AR"], painting: ["CFA AR"],
  // General Studies
  humanities: ["CGS HU"], "social science": ["CGS SS"], "natural science": ["CGS NS"],
  // Hospitality
  hospitality: ["SHA HF"],
  // Physical education
  "physical education": ["PDP"], pe: ["PDP"], gym: ["PDP"], dance: ["PDP DA"], yoga: ["PDP MB"],
};

/** School names -> school prefixes. Used before a department in code forms like "questrom fe 101". */
export const SCHOOL_ALIASES: Record<string, string> = {
  questrom: "QST", smg: "QST", sargent: "SAR", wheelock: "SED", kilachand: "KHC", pardee: "CAS", metropolitan: "MET",
  "arts and sciences": "CAS", "fine arts": "CFA", "general studies": "CGS", communication: "COM", engineering: "ENG",
};

/**
 * Abbreviations and nicknames that prefixes cannot reach. Each word maps to
 * phrases; a phrase matches a title that holds all of its words.
 */
export const SYNONYMS: Record<string, string[]> = {
  orgo: ["organic chemistry"], ochem: ["organic chemistry"], "o chem": ["organic chemistry"],
  pchem: ["physical chemistry"], genchem: ["general chemistry"], gchem: ["general chemistry"],
  linalg: ["linear algebra"], "lin alg": ["linear algebra"],
  diffeq: ["differential equations"], diffeqs: ["differential equations"], odes: ["differential equations"], ode: ["differential equations"], pde: ["partial differential equations"],
  multivar: ["multivariate calculus", "multivariable calculus"], multi: ["multivariate"],
  ml: ["machine learning"], ai: ["artificial intelligence"], nlp: ["natural language processing"],
  os: ["operating systems"], db: ["database"], dbs: ["database"], hci: ["human computer interaction"],
  algo: ["algorithm"], algos: ["algorithm"], swe: ["software engineering"], ux: ["user experience"],
  mgmt: ["management"], mgt: ["management"], mktg: ["marketing"], acct: ["accounting"], biz: ["business"],
  intl: ["international"], govt: ["government"], dept: ["department"], lang: ["language"],
  lab: ["laboratory"], sem: ["seminar"],
  rhet: ["rhetoric"], comp: ["composition", "computer", "computing", "comparative"],
  stats: ["statistics"], stat: ["statistics"], prob: ["probability"], probstat: ["probability statistics"],
  micro: ["microeconomic"], macro: ["macroeconomic"], metrics: ["econometrics"],
  calc: ["calculus"], precalc: ["precalculus"], trig: ["trigonometry"],
  bio: ["biology"], chem: ["chemistry"], phys: ["physics"], psych: ["psychology"], philo: ["philosophy"], phil: ["philosophy"],
  anthro: ["anthropology"], soc: ["sociology"], econ: ["economics"], poli: ["political"], polisci: ["political science"],
  neuro: ["neuroscience"], astro: ["astronomy"], gen: ["general"],
  "comp sci": ["computer science"], compsci: ["computer science"], cs: ["computer science"],
  wwii: ["world war 2"], ww2: ["world war 2"], wwi: ["world war 1"], ww1: ["world war 1"],
  "1": ["first"], "2": ["second"], "3": ["third"], "4": ["fourth"],
  "us": ["american", "united states"], usa: ["american", "united states"], america: ["american"],
};

/** Query words that mean "a first course", satisfied by 100-level courses. */
export const INTRO_WORDS = ["intro", "introduction", "introductory", "beginning", "beginner", "elementary", "basic", "basics", "fundamentals", "first"];

/** Extra names for BU Hub units, beyond each unit's code and full name. */
export const HUB_ALIASES: Record<string, string[]> = {
  PLM: ["philosophical inquiry and life's meanings", "philosophical inquiry", "life's meanings"],
  AEX: ["aesthetic exploration", "aesthetics"],
  HCO: ["historical consciousness"],
  SI1: ["scientific inquiry 1"], SI2: ["scientific inquiry 2"],
  SO1: ["social inquiry 1"], SO2: ["social inquiry 2"],
  QR1: ["quantitative reasoning 1", "quant reasoning 1"], QR2: ["quantitative reasoning 2", "quant reasoning 2"],
  IIC: ["individual in community"],
  GCI: ["global citizenship and intercultural literacy", "global citizenship", "intercultural literacy"],
  ETR: ["ethical reasoning"],
  FYW: ["first year writing", "first year writing seminar", "writing seminar"],
  WRI: ["writing research and inquiry", "writing research inquiry"],
  WIN: ["writing intensive", "writing intensive course"],
  OSC: ["oral communication", "signed communication", "oral and signed communication", "public speaking"],
  DME: ["digital multimedia expression", "digital multimedia", "multimedia expression"],
  CRT: ["critical thinking"],
  RIL: ["research and information literacy", "information literacy"],
  TWC: ["teamwork", "teamwork collaboration", "collaboration"],
  CRI: ["creativity innovation", "creativity and innovation"],
};

/** Hub names without their I/II, standing for both units. */
export const HUB_FAMILIES: Record<string, string[]> = {
  "scientific inquiry": ["SI1", "SI2"], "social inquiry": ["SO1", "SO2"], "quantitative reasoning": ["QR1", "QR2"],
  "quant reasoning": ["QR1", "QR2"], qr: ["QR1", "QR2"],
};

/** Words dropped from queries and titles before matching. */
export const STOPWORDS = new Set(["a", "an", "and", "the", "of", "to", "in", "for", "on", "with", "at", "by", "from", "s", "or", "into", "as", "&"]);

/** Words dropped from queries only: they describe the search, not the course. */
export const QUERY_FILLER = new Set(["hub", "course", "courses", "class", "classes", "unit", "units"]);
