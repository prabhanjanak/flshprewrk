export interface SpecialityRubric {
  key: string;
  mcqMax: number;
  hasSplitMcq: boolean;
  mcqCommonMax: number;
  mcqSpecMax: number;
  vivaMax: number;
  mindMatterMax: number;
  totalMax: number;
  mcqNote: string;
}

export const MIND_MATTER_MAX = 10;
export const FELLOWSHIP_TOTAL_MAX = 110;

export function canonicalSpecRubricKey(name: string | null | undefined): string {
  const n = String(name ?? "").toLowerCase().trim();
  if (!n) return "";
  if (n === "iol" || n === "iol fellowship" || n.includes("cataract & iol") || n.includes("cataract and iol") || /\biol\b/.test(n)) return "iol";
  if (n.includes("phaco") || n.includes("refractive")) return "phacorefractive";
  if (n.includes("vitreo")) return "vitreoretina";
  if (n.includes("medical retina")) return "medicalretina";
  if (n.includes("cornea")) return "cornea";
  if (n.includes("glaucoma")) return "glaucoma";
  if (n.includes("pediatric") || n.includes("paediatric")) return "pediatricophthalmology";
  if (n.includes("oculo") || n.includes("orbit")) return "oculoplasty";
  return n.replace(/[^a-z0-9]/g, "");
}

/**
 * Official SAV Fellowship Evaluation Rubrics (Total = 110 Marks across all 8 subspecialties):
 * - IOL & Phaco Refractive: 25 MCQ + 75 Viva Interview + 10 Mind Matters = 110
 * - Retina (VR, MR):        40 Speciality MCQ + 60 Viva Interview + 10 Mind Matters = 110
 * - Anterior Other 4 (Cornea, Glaucoma, Pediatric, Oculoplasty): 40 MCQ (25 Common + 15 Speciality) + 60 Viva + 10 Mind Matters = 110
 */
export function getSpecialityRubric(specName: string | null | undefined): SpecialityRubric {
  const key = canonicalSpecRubricKey(specName);
  if (key === "iol" || key === "phacorefractive") {
    return {
      key,
      mcqMax: 25,
      hasSplitMcq: false,
      mcqCommonMax: 25,
      mcqSpecMax: 0,
      vivaMax: 75,
      mindMatterMax: MIND_MATTER_MAX,
      totalMax: FELLOWSHIP_TOTAL_MAX,
      mcqNote: "25 Common Anterior MCQs",
    };
  }
  if (key === "vitreoretina" || key === "medicalretina") {
    return {
      key,
      mcqMax: 40,
      hasSplitMcq: false,
      mcqCommonMax: 0,
      mcqSpecMax: 0,
      vivaMax: 60,
      mindMatterMax: MIND_MATTER_MAX,
      totalMax: FELLOWSHIP_TOTAL_MAX,
      mcqNote: "40 Speciality MCQs (Separate Retina Paper)",
    };
  }
  return {
    key,
    mcqMax: 40,
    hasSplitMcq: true,
    mcqCommonMax: 25,
    mcqSpecMax: 15,
    vivaMax: 60,
    mindMatterMax: MIND_MATTER_MAX,
    totalMax: FELLOWSHIP_TOTAL_MAX,
    mcqNote: "25 Common + 15 Speciality MCQs",
  };
}

export function getMcqMaxForSpec(specName: string | null | undefined): number {
  return getSpecialityRubric(specName).mcqMax;
}

export function getVivaMaxForSpec(specName: string | null | undefined): number {
  return getSpecialityRubric(specName).vivaMax;
}
