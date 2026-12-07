import { Router } from "express";
import { eq, desc, and, inArray, or } from "drizzle-orm";
import { sql } from "drizzle-orm";
import {
  db,
  readDb,
  candidatesTable,
  unitsTable,
  usersTable,
  programsTable,
  specialitiesTable,
  candidatePreferencesTable,
  documentsTable,
  examAttemptsTable,
  examsTable,
  interviewScoresTable,
  auditLogsTable,
  doctorAssignmentsTable,
  candidateExamAssignmentsTable,
  applicationSubmissionsTable,
  documentTemplatesTable,
  applicationsTable,
  candidateMcqScoresTable,
} from "@workspace/db";
import { requireAuth, requireRole } from "../middleware/auth";
import { sendOfferLetterEmail, sendOfferLetterWithAttachment, sendCallLetterWithAttachment } from "../lib/email";
import { processGoogleDocTemplate } from "../lib/google-docs";
import { emailSettingsTable, applicationFormsTable, batchesTable, batchCandidatesTable, interviewPanelsTable, interviewPanelMembersTable, panelQueueTable } from "@workspace/db";
import PDFDocument from "pdfkit";
import path from "path";
import fs from "fs/promises";
import { parseSpecializationString, formatDOBToStandard, formatToLocalDateTime } from "../lib/utils";
import {
  generateCallLetterPdf,
  generateOfferLetterPdf,
  isRetinaSpecialty,
  getDefaultFellowshipDurationMonths,
  resolveUnitCmoName,
  formatReportingAuthority,
} from "../lib/letters";
import { generateAttendanceSheetPdf, generateAttendanceSheetExcel, type SpecialityAttendanceGroup } from "../lib/attendance-and-ranks";
import * as XLSX from "xlsx";
import * as archiverPkg from "archiver";
import { generateSubmissionPdfBuffer } from "./application-forms";
import { generateApplicationPdfBuffer, appendApplicationToPdfDoc, stampLetterPageFooters } from "../lib/application-pdf";
import { getSpecialityRubric, getMcqMaxForSpec, getVivaMaxForSpec } from "../lib/rubrics";

function createZipArchive(options: any) {
  const pkg = archiverPkg as any;
  if (typeof pkg.ZipArchive === "function") return new pkg.ZipArchive(options);
  if (typeof pkg.default === "function") return pkg.default("zip", options);
  if (typeof pkg === "function") return pkg("zip", options);
  throw new Error("ZipArchive constructor unavailable");
}

const router: Router = Router();

async function fullCandidate(c: typeof candidatesTable.$inferSelect) {
  const units = await db.select().from(unitsTable);
  const unit = c.unitId ? units.find((u) => u.id === c.unitId) : null;
  const prefs = await db.select().from(candidatePreferencesTable).where(eq(candidatePreferencesTable.candidateId, c.id));
  const specs = await db.select().from(specialitiesTable);
  const programs = await db.select().from(programsTable);
  const docs = await db.select().from(documentsTable).where(eq(documentsTable.candidateId, c.id));
  const attempts = await db.select().from(examAttemptsTable).where(eq(examAttemptsTable.candidateId, c.id));
  const exams = await db.select().from(examsTable);
  const interviews = await db.select().from(interviewScoresTable).where(eq(interviewScoresTable.candidateId, c.id));
  const apps = await db.select().from(applicationsTable).where(eq(applicationsTable.candidateId, c.id));
  const batchMarks = await db.select().from(batchCandidatesTable).where(eq(batchCandidatesTable.candidateId, c.id));
  const candMcqRows = await db.select().from(candidateMcqScoresTable).where(eq(candidateMcqScoresTable.candidateId, c.id));
  const mcqScoresBySpec: Record<number, number> = {};
  const mcqPartsBySpec: Record<number, { commonScore: number | null; specialityPartScore: number | null; score: number }> = {};
  for (const r of candMcqRows) {
    mcqScoresBySpec[r.specialityId] = Number(r.score);
    mcqPartsBySpec[r.specialityId] = {
      commonScore: r.commonScore != null ? Number(r.commonScore) : null,
      specialityPartScore: r.specialityPartScore != null ? Number(r.specialityPartScore) : null,
      score: Number(r.score),
    };
  }
  const mmPanelMembers = await db
    .select({ doctorId: interviewPanelMembersTable.doctorId })
    .from(interviewPanelMembersTable)
    .innerJoin(interviewPanelsTable, eq(interviewPanelMembersTable.panelId, interviewPanelsTable.id))
    .where(eq(interviewPanelsTable.isMindMatter, true));
  const mmDoctorIds = new Set(mmPanelMembers.map((m) => m.doctorId));

  const isMindMatterEntry = (i: { specialityId: number | null; doctorId: number }) =>
    i.specialityId === null || mmDoctorIds.has(i.doctorId);

  const mmInterviews = interviews
    .filter(isMindMatterEntry)
    .sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
  const vivaInterviews = interviews
    .filter((i) => !isMindMatterEntry(i) && i.specialityId !== null)
    .sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());

  // Find linked submission by candidateId first, then case-insensitive email
  const matchingSubs = await db
    .select()
    .from(applicationSubmissionsTable)
    .where(
      sql`${applicationSubmissionsTable.candidateId} = ${c.id} OR LOWER(TRIM(${applicationSubmissionsTable.email})) = LOWER(TRIM(${c.email}))`
    )
    .orderBy(desc(applicationSubmissionsTable.submittedAt));
  const sub = matchingSubs.find((s) => s.candidateId === c.id) ?? matchingSubs[0];

  const mcqAttempts = attempts.filter((a) => {
    const e = exams.find((x) => x.id === a.examId);
    return e?.kind === "mcq" && a.score != null;
  });
  const psychoAttempts = attempts.filter((a) => {
    const e = exams.find((x) => x.id === a.examId);
    return e?.kind?.startsWith("psychometric") && a.score != null;
  });
  const batchMcq = batchMarks.find((b) => b.mcqScore != null)?.mcqScore ?? null;
  const batchPsycho = batchMarks.find((b) => b.psychometricScore != null)?.psychometricScore ?? null;

  const mcqScore = c.mcqScore != null && c.mcqScore !== ""
    ? parseFloat(c.mcqScore)
    : mcqAttempts.length > 0
      ? mcqAttempts.reduce((s, a) => s + (a.score ?? 0), 0) / mcqAttempts.length
      : batchMcq;

  const psychometricScore = mmInterviews.length > 0
    ? mmInterviews[0]!.score
    : c.psychometricScore != null && c.psychometricScore !== ""
      ? parseFloat(c.psychometricScore)
      : psychoAttempts.length > 0
        ? psychoAttempts.reduce((s, a) => s + (a.score ?? 0), 0) / psychoAttempts.length
        : batchPsycho;

  const vivaBySpec = new Map<number, number>();
  for (const vi of vivaInterviews) {
    if (vi.specialityId != null && !vivaBySpec.has(vi.specialityId)) {
      vivaBySpec.set(vi.specialityId, vi.score);
    }
  }
  const specVivaValues = [...vivaBySpec.values()];
  const interviewScore = specVivaValues.length > 0
    ? specVivaValues.reduce((s, v) => s + v, 0) / specVivaValues.length
    : null;

  const totalScore = (mcqScore != null || psychometricScore != null || interviewScore != null)
    ? (mcqScore ?? 0) + (psychometricScore ?? 0) + (interviewScore ?? 0)
    : null;

  const canonicalSpecKey = (raw: string): string => {
    const n = raw.toLowerCase().trim();
    if (n === "iol" || n === "iol fellowship" || n.includes("cataract & iol") || n.includes("cataract and iol") || /\biol\b/.test(n)) return "iol";
    if (n.includes("oculo")) return "oculoplasty";
    if (n.includes("pediatric") || n.includes("paediatric")) return "pediatric ophthalmology";
    if (n.includes("vitreo")) return "vitreo retina";
    if (n.includes("medical retina")) return "medical retina";
    if (n.includes("phaco")) return "phaco refractive";
    if (n.includes("glaucoma")) return "glaucoma";
    if (n.includes("cornea")) return "cornea";
    return n.replace(/[^a-z0-9]/g, "");
  };

  const canonicalSpecDisplay = (raw: string): string => {
    const k = canonicalSpecKey(raw);
    const labels: Record<string, string> = {
      iol: "IOL",
      oculoplasty: "Oculoplasty",
      "pediatric ophthalmology": "Pediatric Ophthalmology",
      "vitreo retina": "Vitreo Retina",
      "medical retina": "Medical Retina",
      "phaco refractive": "Phaco Refractive",
      glaucoma: "Glaucoma",
      cornea: "Cornea",
    };
    return labels[k] ?? raw.trim();
  };

  const rawResolvedPrefs = prefs
    .sort((a, b) => a.preferenceOrder - b.preferenceOrder)
    .map((p) => {
      const sp = specs.find((s) => s.id === p.specialityId);
      const pg = sp ? programs.find((g) => g.id === sp.programId) : null;
      return {
        id: p.id,
        specialityId: p.specialityId,
        specialityName: canonicalSpecDisplay(sp?.name ?? ""),
        specialityCode: sp?.code ?? "",
        programName: pg?.name ?? "",
        preferenceOrder: p.preferenceOrder,
      };
    });

  // Deduplicate by canonical speciality key so aliases like "IOL" and "IOL Fellowship" never both appear
  const seenPrefKeys = new Set<string>();
  let resolvedPrefs: typeof rawResolvedPrefs = [];
  for (const item of rawResolvedPrefs) {
    const cKey = item.specialityName ? canonicalSpecKey(item.specialityName) : `id:${item.specialityId}`;
    if (!seenPrefKeys.has(cKey)) {
      seenPrefKeys.add(cKey);
      resolvedPrefs.push({
        ...item,
        preferenceOrder: resolvedPrefs.length + 1,
      });
    }
  }

  if (resolvedPrefs.length === 0 && sub?.specialization) {
    const parsedSpecs = Array.from(new Set(parseSpecializationString(sub.specialization)));
    for (const rawSpecName of parsedSpecs) {
      const cKey = canonicalSpecKey(rawSpecName);
      if (seenPrefKeys.has(cKey)) continue;
      seenPrefKeys.add(cKey);
      const sp = specs.find((s) => canonicalSpecKey(s.name) === cKey);
      const pg = sp ? programs.find((g) => g.id === sp.programId) : null;
      resolvedPrefs.push({
        id: -(resolvedPrefs.length + 1), // virtual ID
        specialityId: sp?.id ?? 0,
        specialityName: canonicalSpecDisplay(sp?.name ?? rawSpecName),
        specialityCode: sp?.code ?? "",
        programName: pg?.name ?? "",
        preferenceOrder: resolvedPrefs.length + 1,
      });
    }
  }

  // Extract selected hospital units strictly for selected specialities across candidate submissions
  const unitsBySpecKey = new Map<string, string[]>();
  const rawCenterTokens: string[] = [];
  const pushUnitsForKey = (specKey: string, val: unknown) => {
    const list = (Array.isArray(val) ? val.map(String) : String(val ?? "").split(","))
      .map((u) => u.trim())
      .filter((u) => u && u !== "{}" && u !== "[]" && !/^not[\s_]?applicable$/i.test(u));
    if (list.length === 0) return;
    if (!unitsBySpecKey.has(specKey)) unitsBySpecKey.set(specKey, []);
    const existing = unitsBySpecKey.get(specKey)!;
    for (const u of list) {
      if (!existing.some((e) => e.toLowerCase() === u.toLowerCase())) existing.push(u);
    }
  };
  for (const sItem of matchingSubs) {
    const cp = sItem.centerPreference;
    if (cp && cp.trim() && cp.trim() !== "{}" && cp.trim() !== "[]") {
      try {
        const parsed = JSON.parse(cp);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          for (const [k, v] of Object.entries(parsed)) {
            pushUnitsForKey(canonicalSpecKey(k), v);
          }
        } else if (Array.isArray(parsed)) {
          parsed.map(String).map((x) => x.trim()).filter(Boolean).forEach((u) => {
            if (!rawCenterTokens.includes(u)) rawCenterTokens.push(u);
          });
        }
      } catch {
        const trimmed = cp.trim();
        if (!/^not[\s_]?applicable$/i.test(trimmed)) {
          trimmed.split(/[,;]/).map((x) => x.trim()).filter(Boolean).forEach((u) => {
            if (!rawCenterTokens.includes(u)) rawCenterTokens.push(u);
          });
        }
      }
    }
    const extraUnitSources = [sItem.formData, sItem.customAnswers];
    for (const src of extraUnitSources) {
      if (src && typeof src === "object" && !Array.isArray(src)) {
        const obj = src as Record<string, unknown>;
        for (const [k, v] of Object.entries(obj)) {
          if (k.startsWith("unit_") && v) {
            pushUnitsForKey(canonicalSpecKey(k.replace(/^unit_/, "").replace(/_/g, " ")), v);
          }
        }
        if (obj.centerPreference && typeof obj.centerPreference === "object" && !Array.isArray(obj.centerPreference)) {
          for (const [k, v] of Object.entries(obj.centerPreference as Record<string, unknown>)) {
            pushUnitsForKey(canonicalSpecKey(k), v);
          }
        }
      }
    }
  }
  const selectedUnitPreferences: Array<{ specialityName: string; units: string[] }> = resolvedPrefs
    .map((p) => {
      const cKey = canonicalSpecKey(p.specialityName);
      const matched = unitsBySpecKey.get(cKey) ?? [];
      return {
        specialityName: p.specialityName,
        units: matched.length > 0 ? matched : (resolvedPrefs.length === 1 ? rawCenterTokens : []),
      };
    })
    .filter((entry) => entry.units.length > 0);
  const formattedCenterPreference = selectedUnitPreferences.length > 0
    ? selectedUnitPreferences.map((e) => `${e.specialityName}: ${e.units.join(", ")}`).join(" | ")
    : (rawCenterTokens.length > 0 ? rawCenterTokens.join(", ") : null);

  const specializations = resolvedPrefs.map((p) => p.specialityName).filter(Boolean);

  // Ensure every resolved preference has an application record with a hall ticket number
  const appSpecIds = new Set(apps.map((a) => a.specialityId));
  for (const pref of resolvedPrefs) {
    if (pref.specialityId && pref.specialityId > 0 && !appSpecIds.has(pref.specialityId)) {
      const sp = specs.find((s) => s.id === pref.specialityId);
      const prefix = sp?.code ? sp.code.toUpperCase() : "GEN";
      const year = 2026;
      try {
        const countResult = await db.execute(sql`
          SELECT COUNT(*)::int as count FROM applications WHERE speciality_id = ${pref.specialityId} AND hall_ticket_number IS NOT NULL
        `);
        const seq = Number(countResult.rows[0]?.count ?? 0) + 1;
        const hallTicketNumber = `${prefix}-${year}-${String(seq).padStart(3, "0")}`;
        const [newApp] = await db.insert(applicationsTable).values({
          candidateId: c.id,
          specialityId: pref.specialityId,
          hallTicketNumber,
          status: "approved",
        }).returning();
        if (newApp) {
          apps.push(newApp);
          appSpecIds.add(pref.specialityId);
        }
      } catch {
        // Fallback in-memory application representation if already existing or read-only
        apps.push({
          id: -pref.specialityId,
          candidateId: c.id,
          specialityId: pref.specialityId,
          hallTicketNumber: `${prefix}-${year}-001`,
          status: "approved",
          batchId: null,
          interviewSlot: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as any);
      }
    }
  }

  // Map applied specialities with existing interview scores & per-speciality MCQ rubric metadata
  const appliedSpecialities = resolvedPrefs.map((p) => {
    const scoreEntry = vivaInterviews.find((i) => i.specialityId === p.specialityId);
    const rubric = getSpecialityRubric(p.specialityName);
    const parts = p.specialityId ? mcqPartsBySpec[p.specialityId] : undefined;
    const specMcq = p.specialityId && mcqScoresBySpec[p.specialityId] !== undefined
      ? mcqScoresBySpec[p.specialityId]!
      : mcqScore;
    return {
      specialityId: p.specialityId,
      specialityName: p.specialityName,
      specialityCode: p.specialityCode,
      preferenceOrder: p.preferenceOrder,
      score: scoreEntry ? scoreEntry.score : null,
      remarks: scoreEntry ? scoreEntry.remarks : null,
      submittedAt: scoreEntry?.submittedAt ? scoreEntry.submittedAt.toISOString() : null,
      doctorId: scoreEntry ? scoreEntry.doctorId : null,
      mcqScore: specMcq,
      mcqCommonScore: parts?.commonScore ?? null,
      mcqSpecPartScore: parts?.specialityPartScore ?? null,
      hasSplitMcq: rubric.hasSplitMcq,
      mcqCommonMax: rubric.mcqCommonMax,
      mcqSpecMax: rubric.mcqSpecMax,
      mcqMax: rubric.mcqMax,
      vivaMax: rubric.vivaMax,
    };
  });

  return {
    id: c.id,
    candidateCode: c.candidateCode,
    fullName: c.fullName,
    email: c.email,
    phone: c.phone,
    unitId: c.unitId,
    unitName: unit?.name ?? null,
    unitCmoName: unit ? resolveUnitCmoName(unit.name, unit.cmoName) : null,
    status: c.status,
    isAbsent: Boolean(c.isAbsent),
    absentReason: c.absentReason ?? null,
    absentMarkedAt: c.absentMarkedAt ? c.absentMarkedAt.toISOString() : null,
    mcqScore,
    mcqScoresBySpec,
    mcqPartsBySpec,
    psychometricScore,
    interviewScore,
    totalScore,
    rank: null,
    createdAt: c.createdAt.toISOString(),
    dateOfBirth: formatDOBToStandard(c.dateOfBirth),
    gender: c.gender || sub?.gender || null,
    qualification: c.qualification || sub?.degree || null,
    collegeName: c.collegeName || sub?.medicalCollege || null,
    address: c.address || sub?.permanentAddress || null,
    specializations,
    preferences: resolvedPrefs,
    appliedSpecialities,
    interviewScores: interviews.map((i) => ({
      id: i.id,
      specialityId: i.specialityId,
      doctorId: i.doctorId,
      score: i.score,
      remarks: i.remarks,
      submittedAt: i.submittedAt.toISOString(),
    })),
    documents: docs.map((d) => ({
      id: d.id,
      docType: d.docType,
      fileName: d.fileName,
      fileUrl: d.fileUrl ?? null,
      uploadedAt: d.uploadedAt.toISOString(),
    })),
    attempts: attempts.map((a) => {
      const e = exams.find((x) => x.id === a.examId);
      return {
        id: a.id,
        examId: a.examId,
        examTitle: e?.title ?? "",
        examKind: e?.kind ?? "",
        score: a.score,
        maxScore: a.maxScore,
        submittedAt: a.submittedAt?.toISOString() ?? null,
        startedAt: a.startedAt.toISOString(),
      };
    }),
    paymentInfo: sub ? {
      amount: sub.paidAmount ? (sub.paidAmount > 100000 ? sub.paidAmount / 100 : sub.paidAmount) : null,
      id: sub.paymentId,
      mode: sub.paymentMode
    } : null,
    centerPreference: formattedCenterPreference,
    selectedUnitPreferences,
    submissionId: sub?.id ?? null,
    reviewNotes: sub?.reviewNotes ?? null,
    pgQualifications: sub?.pgQualifications ?? null,
    applications: apps.map((a) => ({
      id: a.id,
      specialityId: a.specialityId,
      hallTicketNumber: a.hallTicketNumber,
      status: a.status,
      batchId: a.batchId,
      interviewSlot: a.interviewSlot,
    })),
    // Detailed application submission fields for doctor view
    submission: sub ? {
      id: sub.id,
      applicationId: sub.applicationId,
      fullName: sub.fullName,
      email: sub.email,
      phone: sub.phone,
      dateOfBirth: formatDOBToStandard(sub.dateOfBirth),
      gender: sub.gender,
      maritalStatus: sub.maritalStatus,
      spouseDetails: sub.spouseDetails,
      permanentAddress: sub.permanentAddress,
      mailingAddress: sub.mailingAddress,
      degree: sub.degree,
      medicalCollege: sub.medicalCollege,
      university: sub.university,
      medicalCouncilNumber: sub.medicalCouncilNumber,
      pgQualifications: sub.pgQualifications,
      doQualification: sub.doQualification,
      doDetails: sub.doDetails,
      msMdQualification: sub.msMdQualification,
      msMdDetails: sub.msMdDetails,
      dnbQualification: sub.dnbQualification,
      dnbDetails: sub.dnbDetails,
      otherTraining: sub.otherTraining,
      diagnosticSkills: sub.diagnosticSkills,
      surgicalExperience: sub.surgicalExperience,
      totalSurgeries: sub.totalSurgeries,
      publications: sub.publications,
      presentations: sub.presentations,
      healthDeclaration: sub.healthDeclaration,
      healthDetails: sub.healthDetails,
      medicalConditions: sub.medicalConditions,
      previousApplicationMonthYear: sub.previousApplicationMonthYear,
      referralSource: sub.referralSource,
      referredByName: sub.referredByName,
      mediaSource: sub.mediaSource,
      lor1Url: sub.lor1Url,
      lor1RefName: sub.lor1RefName,
      lor1RefContact: sub.lor1RefContact,
      lor1RefEmail: sub.lor1RefEmail,
      lor2Url: sub.lor2Url,
      lor2RefName: sub.lor2RefName,
      lor2RefContact: sub.lor2RefContact,
      lor2RefEmail: sub.lor2RefEmail,
      photoUrl: sub.photoUrl,
      paymentUrl: sub.paymentUrl,
      otherInformation: sub.otherInformation,
      specialization: sub.specialization ?? null,
      centerPreference: sub.centerPreference ?? null,
      customAnswers: sub.customAnswers ?? null,
      formData: sub.formData ?? null,
      declarationAccepted: sub.declarationAccepted ?? null,
      submittedAt: sub.submittedAt ? sub.submittedAt.toISOString() : null,
    } : null,
  };
}

// GET /candidates — list candidates
router.get("/candidates", requireAuth, async (req, res) => {
  const programId = req.query["programId"] ? Number(req.query["programId"]) : null;
  const unitIdRaw = req.query["unitId"] ? Number(req.query["unitId"]) : undefined;
  const status = req.query["status"] as string | undefined;

  // Unit coordinator: force-filter to their unit
  let effectiveUnit = unitIdRaw;
  if (req.user!.role === "unit_coordinator") {
    const [u] = await readDb.select().from(usersTable).where(eq(usersTable.id, req.user!.userId));
    effectiveUnit = u?.unitId ?? -1;
  }

  let candidates = await readDb.select().from(candidatesTable)
    .where(eq(candidatesTable.isMock, (req as any).isMockMode))
    .orderBy(desc(candidatesTable.createdAt));
  if (effectiveUnit !== undefined) candidates = candidates.filter((c) => c.unitId === effectiveUnit);
  if (status) candidates = candidates.filter((c) => c.status === status);

  if (programId) {
    const specs = await readDb.select().from(specialitiesTable).where(eq(specialitiesTable.programId, programId));
    const forms = await readDb.select().from(applicationFormsTable).where(eq(applicationFormsTable.programId, programId));
    const specIds = new Set(specs.map((s) => s.id));
    const formIds = new Set(forms.map((f) => f.id));

    const candIdsFromPrefs = specIds.size > 0 
      ? (await readDb.select({ candidateId: candidatePreferencesTable.candidateId }).from(candidatePreferencesTable).where(inArray(candidatePreferencesTable.specialityId, [...specIds]))).map(p => p.candidateId)
      : [];
    const candIdsFromApps = specIds.size > 0
      ? (await readDb.select({ candidateId: applicationsTable.candidateId }).from(applicationsTable).where(inArray(applicationsTable.specialityId, [...specIds]))).map(a => a.candidateId)
      : [];
    const candIdsFromSubs = formIds.size > 0
      ? (await readDb.select({ candidateId: applicationSubmissionsTable.candidateId }).from(applicationSubmissionsTable).where(inArray(applicationSubmissionsTable.formId, [...formIds]))).map(s => s.candidateId).filter((id): id is number => typeof id === "number" && id > 0)
      : [];

    const allowedCandIds = new Set([...candIdsFromPrefs, ...candIdsFromApps, ...candIdsFromSubs]);
    candidates = candidates.filter((c) => allowedCandIds.has(c.id));
  }

  let units: any[] = [];
  let allPrefs: any[] = [];
  let allSpecs: any[] = [];
  let allDocs: any[] = [];
  let allSubmissions: any[] = [];
  let allApplications: any[] = [];
  let allScores: any[] = [];
  let allAttempts: any[] = [];
  let allExams: any[] = [];
  let allBatchMarks: any[] = [];
  let allMcqScoreRows: any[] = [];
  let mmDoctorIds = new Set<number>();

  if (candidates.length > 0) {
    const candidateIds = candidates.map((c) => c.id);
    const emails = candidates.map((c) => c.email.toLowerCase().trim()).filter(Boolean);

    units = await readDb.select().from(unitsTable);
    allPrefs = await readDb.select().from(candidatePreferencesTable).where(inArray(candidatePreferencesTable.candidateId, candidateIds));
    allSpecs = await readDb.select().from(specialitiesTable);
    allDocs = await readDb.select().from(documentsTable).where(inArray(documentsTable.candidateId, candidateIds));
    allSubmissions = emails.length > 0 
      ? await readDb.select().from(applicationSubmissionsTable).where(
          or(
            inArray(applicationSubmissionsTable.candidateId, candidateIds),
            inArray(sql`LOWER(email)`, emails)
          )
        )
      : await readDb.select().from(applicationSubmissionsTable).where(inArray(applicationSubmissionsTable.candidateId, candidateIds));
    allApplications = await readDb.select().from(applicationsTable).where(inArray(applicationsTable.candidateId, candidateIds));
    allScores = await readDb.select().from(interviewScoresTable).where(inArray(interviewScoresTable.candidateId, candidateIds));
    allAttempts = await readDb.select().from(examAttemptsTable).where(inArray(examAttemptsTable.candidateId, candidateIds));
    allExams = await readDb.select().from(examsTable);
    allBatchMarks = await readDb.select().from(batchCandidatesTable).where(inArray(batchCandidatesTable.candidateId, candidateIds));
    allMcqScoreRows = await readDb.select().from(candidateMcqScoresTable).where(inArray(candidateMcqScoresTable.candidateId, candidateIds));
    const mmMembers = await readDb
      .select({ doctorId: interviewPanelMembersTable.doctorId })
      .from(interviewPanelMembersTable)
      .innerJoin(interviewPanelsTable, eq(interviewPanelMembersTable.panelId, interviewPanelsTable.id))
      .where(eq(interviewPanelsTable.isMindMatter, true));
    mmDoctorIds = new Set(mmMembers.map((m) => m.doctorId));
  }

  const unitsMap = new Map(units.map(u => [u.id, u]));
  const specsMap = new Map(allSpecs.map(s => [s.id, s]));
  const examsMap = new Map(allExams.map(e => [e.id, e]));

  const prefsByCandidate = new Map<number, typeof allPrefs>();
  for (const p of allPrefs) {
    if (!prefsByCandidate.has(p.candidateId)) prefsByCandidate.set(p.candidateId, []);
    prefsByCandidate.get(p.candidateId)!.push(p);
  }

  const docsByCandidate = new Map<number, typeof allDocs>();
  for (const d of allDocs) {
    if (!docsByCandidate.has(d.candidateId)) docsByCandidate.set(d.candidateId, []);
    docsByCandidate.get(d.candidateId)!.push(d);
  }

  const submissionsByCandidate = new Map<number, typeof allSubmissions[0]>();
  const submissionsByEmail = new Map<string, typeof allSubmissions[0]>();
  for (const s of allSubmissions) {
    if (s.candidateId) submissionsByCandidate.set(s.candidateId, s);
    if (s.email) submissionsByEmail.set(s.email.toLowerCase().trim(), s);
  }

  const scoresByCandidate = new Map<number, typeof allScores>();
  for (const s of allScores) {
    if (!scoresByCandidate.has(s.candidateId)) scoresByCandidate.set(s.candidateId, []);
    scoresByCandidate.get(s.candidateId)!.push(s);
  }

  const attemptsByCandidate = new Map<number, typeof allAttempts>();
  for (const a of allAttempts) {
    if (!attemptsByCandidate.has(a.candidateId)) attemptsByCandidate.set(a.candidateId, []);
    attemptsByCandidate.get(a.candidateId)!.push(a);
  }

  const batchByCandidate = new Map<number, typeof allBatchMarks>();
  for (const b of allBatchMarks) {
    if (!batchByCandidate.has(b.candidateId)) batchByCandidate.set(b.candidateId, []);
    batchByCandidate.get(b.candidateId)!.push(b);
  }

  const mcqByCandidateSpec = new Map<number, Record<number, number>>();
  const mcqPartsByCandidateSpec = new Map<number, Record<number, { commonScore: number | null; specialityPartScore: number | null; score: number }>>();
  for (const row of allMcqScoreRows) {
    if (!mcqByCandidateSpec.has(row.candidateId)) mcqByCandidateSpec.set(row.candidateId, {});
    if (!mcqPartsByCandidateSpec.has(row.candidateId)) mcqPartsByCandidateSpec.set(row.candidateId, {});
    mcqByCandidateSpec.get(row.candidateId)![row.specialityId] = Number(row.score);
    mcqPartsByCandidateSpec.get(row.candidateId)![row.specialityId] = {
      commonScore: row.commonScore != null ? Number(row.commonScore) : null,
      specialityPartScore: row.specialityPartScore != null ? Number(row.specialityPartScore) : null,
      score: Number(row.score),
    };
  }

  const out = candidates.map((c) => {
    const unit = c.unitId ? unitsMap.get(c.unitId) : null;
    const rawPrefs = (prefsByCandidate.get(c.id) || [])
      .sort((a, b) => a.preferenceOrder - b.preferenceOrder);
    const seenPrefIds = new Set<number>();
    const prefs = rawPrefs.filter((p) => {
      if (seenPrefIds.has(p.specialityId)) return false;
      seenPrefIds.add(p.specialityId);
      return true;
    });
    const canonicalDisplayList = (raw: string[]): string[] => {
      const seen = new Set<string>();
      const resList: string[] = [];
      for (const item of raw) {
        const n = item.toLowerCase().trim();
        let key = n.replace(/[^a-z0-9]/g, "");
        let label = item.trim();
        if (n === "iol" || n === "iol fellowship" || n.includes("cataract & iol") || /\biol\b/.test(n)) {
          key = "iol"; label = "IOL";
        } else if (n.includes("oculo")) {
          key = "oculoplasty"; label = "Oculoplasty";
        } else if (n.includes("pediatric") || n.includes("paediatric")) {
          key = "pediatricophthalmology"; label = "Pediatric Ophthalmology";
        } else if (n.includes("vitreo")) {
          key = "vitreoretina"; label = "Vitreo Retina";
        } else if (n.includes("medical retina")) {
          key = "medicalretina"; label = "Medical Retina";
        } else if (n.includes("phaco")) {
          key = "phacorefractive"; label = "Phaco Refractive";
        } else if (n.includes("glaucoma")) {
          key = "glaucoma"; label = "Glaucoma";
        } else if (n.includes("cornea")) {
          key = "cornea"; label = "Cornea";
        }
        if (label && !seen.has(key)) {
          seen.add(key);
          resList.push(label);
        }
      }
      return resList;
    };
    let specializations = canonicalDisplayList(
      prefs
        .map((p) => specsMap.get(p.specialityId)?.name ?? "")
        .filter(Boolean)
    );
    if (specializations.length === 0) {
      const sub = submissionsByCandidate.get(c.id) || (c.email ? submissionsByEmail.get(c.email.toLowerCase().trim()) : null);
      if (sub && sub.specialization) {
        specializations = canonicalDisplayList(parseSpecializationString(sub.specialization));
      }
    }
    const documents = (docsByCandidate.get(c.id) || [])
      .map((d) => ({ id: d.id, docType: d.docType, fileName: d.fileName, fileUrl: d.fileUrl }));
    const candScores = [...(scoresByCandidate.get(c.id) || [])]
      .sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
    const candAttempts = attemptsByCandidate.get(c.id) || [];
    const candBatch = batchByCandidate.get(c.id) || [];
    const sub = submissionsByCandidate.get(c.id) || (c.email ? submissionsByEmail.get(c.email.toLowerCase().trim()) : null);

    const isMM = (s: { specialityId: number | null; doctorId: number }) =>
      s.specialityId === null || mmDoctorIds.has(s.doctorId);

    const mmScores = candScores.filter(isMM);
    const vivaScores = candScores.filter((s) => !isMM(s) && s.specialityId !== null);

    const mcqAttempts = candAttempts.filter((a) => examsMap.get(a.examId)?.kind === "mcq" && a.score != null);
    const psychoAttempts = candAttempts.filter((a) => examsMap.get(a.examId)?.kind?.startsWith("psychometric") && a.score != null);
    const batchMcq = candBatch.find((b) => b.mcqScore != null)?.mcqScore ?? null;
    const batchPsycho = candBatch.find((b) => b.psychometricScore != null)?.psychometricScore ?? null;

    const mcqVal = c.mcqScore != null && c.mcqScore !== ""
      ? parseFloat(c.mcqScore)
      : mcqAttempts.length > 0
        ? mcqAttempts.reduce((acc, a) => acc + (a.score ?? 0), 0) / mcqAttempts.length
        : batchMcq;

    const psyVal = mmScores.length > 0
      ? mmScores[0]!.score
      : c.psychometricScore != null && c.psychometricScore !== ""
        ? parseFloat(c.psychometricScore)
        : psychoAttempts.length > 0
          ? psychoAttempts.reduce((acc, a) => acc + (a.score ?? 0), 0) / psychoAttempts.length
          : batchPsycho;

    // One consensus score per speciality (latest submission)
    const specialityScores: Record<number, number> = {};
    for (const vs of vivaScores) {
      if (vs.specialityId != null && specialityScores[vs.specialityId] === undefined) {
        specialityScores[vs.specialityId] = vs.score;
      }
    }
    const specScoreVals = Object.values(specialityScores);
    const vivaVal = specScoreVals.length > 0
      ? specScoreVals.reduce((acc, v) => acc + v, 0) / specScoreVals.length
      : null;

    return {
      id: c.id,
      candidateCode: c.candidateCode,
      fullName: c.fullName,
      email: c.email,
      phone: c.phone,
      unitId: c.unitId,
      unitName: unit?.name ?? null,
      unitCmoName: unit ? resolveUnitCmoName(unit.name, unit.cmoName) : null,
      offerSent: Boolean(sub?.reviewNotes?.includes("[OFFER SENT]")),
      status: c.status,
      isAbsent: Boolean(c.isAbsent),
      absentReason: c.absentReason ?? null,
      absentMarkedAt: c.absentMarkedAt ? c.absentMarkedAt.toISOString() : null,
      specializations,
      preferences: prefs.map((p) => ({
        id: p.id,
        specialityId: p.specialityId,
        preferenceOrder: p.preferenceOrder
      })),
      documents,
      mcqScore: mcqVal,
      mcqScoresBySpec: mcqByCandidateSpec.get(c.id) ?? {},
      mcqPartsBySpec: mcqPartsByCandidateSpec.get(c.id) ?? {},
      psychometricScore: psyVal,
      specialityScores,
      interviewScore: vivaVal,
      totalScore: (mcqVal !== null || psyVal !== null || vivaVal !== null)
        ? (mcqVal ?? 0) + (psyVal ?? 0) + (vivaVal ?? 0)
        : null,
      rank: null,
      createdAt: c.createdAt.toISOString(),
      dateOfBirth: formatDOBToStandard(c.dateOfBirth),
      gender: c.gender,
      qualification: c.qualification,
      collegeName: c.collegeName,
      address: c.address,
      photoUrl: sub?.photoUrl || documents.find(d => d.docType?.toLowerCase().includes("photo"))?.fileUrl || null,
      lor1Url: sub?.lor1Url || documents.find(d => d.docType?.includes("LOR1"))?.fileUrl || null,
      lor2Url: sub?.lor2Url || documents.find(d => d.docType?.includes("LOR2"))?.fileUrl || null,
      lor1RefName: sub?.lor1RefName || null,
      lor2RefName: sub?.lor2RefName || null,
      paymentInfo: (() => {
        const s = sub || allSubmissions.find(s => s.email?.toLowerCase() === c.email?.toLowerCase());
        if (!s) return null;
        return {
          amount: s.paidAmount ? (s.paidAmount > 100000 ? s.paidAmount / 100 : s.paidAmount) : null,
          id: s.paymentId,
          mode: s.paymentMode
        };
      })(),
      centerPreference: sub?.centerPreference ?? null,
      submissionId: sub?.id ?? null,
      reviewNotes: sub?.reviewNotes ?? null,
      pgQualifications: sub?.pgQualifications ?? null,
      applications: allApplications.filter((a) => a.candidateId === c.id).map((a) => ({
        id: a.id,
        specialityId: a.specialityId,
        hallTicketNumber: a.hallTicketNumber,
        status: a.status,
        batchId: a.batchId,
        interviewSlot: a.interviewSlot,
      })),
    };
  });
  res.json(out);
});

// ── Shared style constants for candidate export ────────────────────────────
const HEADER_FONT  = { bold: true, color: { rgb: "FFFFFF" }, sz: 11, name: "Calibri" };
const HEADER_ALIGN = { horizontal: "center", vertical: "center", wrapText: false };
const ROW_EVEN     = { patternType: "solid", fgColor: { rgb: "E8F0FE" } }; // light blue
const ROW_ODD      = { patternType: "solid", fgColor: { rgb: "FFFFFF" } }; // white
const BODY_FONT    = { sz: 10, name: "Calibri" };
const BODY_ALIGN   = { horizontal: "left", vertical: "center", wrapText: false };
const THIN_BORDER  = {
  top:    { style: "thin", color: { rgb: "C5D3E8" } },
  bottom: { style: "thin", color: { rgb: "C5D3E8" } },
  left:   { style: "thin", color: { rgb: "C5D3E8" } },
  right:  { style: "thin", color: { rgb: "C5D3E8" } },
};
// Retina segment highlight fill
const RETINA_FILL  = { patternType: "solid", fgColor: { rgb: "FFF3CD" } }; // amber-tinted
const RETINA_FONT  = { sz: 10, name: "Calibri", color: { rgb: "7B3F00" }, bold: true };

// Per-sheet header colour palette (one per sheet)
const SHEET_HEADER_COLORS: Record<string, string> = {
  "General":                "0B4A8F", // deep navy
  "Cornea":                 "006064", // teal
  "Glaucoma":               "311B92", // deep purple
  "IOL Fellowship":         "1A237E", // indigo
  "Medical Retina":         "880E4F", // deep pink
  "Oculoplasty":            "BF360C", // deep orange
  "Pediatric Ophthalmology":"1B5E20", // deep green
  "Phaco Refractive":       "4A148C", // purple
  "Vitreo Retina":          "B71C1C", // deep red
};

function buildStyledSheet(rows: Record<string, any>[], sheetName: string): XLSX.WorkSheet {
  if (rows.length === 0) {
    // Return an empty sheet with just headers
    const ws = XLSX.utils.json_to_sheet([]);
    return ws;
  }

  const headers = Object.keys(rows[0]);
  const numCols = headers.length;
  const numRows = rows.length;
  const headerColor = SHEET_HEADER_COLORS[sheetName] ?? "0B4A8F";

  // Build worksheet data array (header + data rows)
  const wsData: any[][] = [headers, ...rows.map(r => headers.map(h => r[h] ?? ""))];
  const ws: XLSX.WorkSheet = XLSX.utils.aoa_to_sheet(wsData);

  // Apply cell styles
  for (let R = 0; R <= numRows; R++) {
    for (let C = 0; C < numCols; C++) {
      const addr = XLSX.utils.encode_cell({ r: R, c: C });
      if (!ws[addr]) continue;
      const cell = ws[addr];

      if (R === 0) {
        // Header row
        cell.s = {
          fill:      { patternType: "solid", fgColor: { rgb: headerColor } },
          font:      HEADER_FONT,
          alignment: HEADER_ALIGN,
          border:    THIN_BORDER,
        };
      } else {
        // Data rows — highlight Retina/Anterior column cells
        const colHeader = headers[C];
        const cellVal   = String(cell.v ?? "");
        const isRetina  = colHeader === "Retina/Anterior" && cellVal === "Retina";
        cell.s = {
          fill:      isRetina ? RETINA_FILL : (R % 2 === 0 ? ROW_ODD : ROW_EVEN),
          font:      isRetina ? RETINA_FONT : BODY_FONT,
          alignment: BODY_ALIGN,
          border:    THIN_BORDER,
        };
      }
    }
  }

  // Auto-fit column widths
  ws["!cols"] = headers.map((h) => {
    let maxLen = h.length;
    for (const row of rows) {
      const v = row[h];
      if (v != null) maxLen = Math.max(maxLen, String(v).length);
    }
    return { wch: Math.min(maxLen + 4, 50) };
  });

  // Freeze header row
  ws["!freeze"] = { xSplit: 0, ySplit: 1, topLeftCell: "A2", activePane: "bottomLeft", state: "frozen" };

  // Auto-filter
  ws["!autofilter"] = {
    ref: XLSX.utils.encode_range({ s: { c: 0, r: 0 }, e: { c: numCols - 1, r: numRows } }),
  };

  // Row height for header
  ws["!rows"] = [{ hpt: 22 }, ...Array(numRows).fill({ hpt: 18 })];

  return ws;
}

router.get("/candidates/export", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator"), async (req, res) => {
  try {
    const candidates = await db.select().from(candidatesTable)
      .where(eq(candidatesTable.isMock, (req as any).isMockMode))
      .orderBy(desc(candidatesTable.createdAt));

    // Export ALL candidates (all statuses), not just approved
    const units        = await db.select().from(unitsTable);
    const allPrefs     = await db.select().from(candidatePreferencesTable);
    const allSpecs     = await db.select().from(specialitiesTable);
    const allSubmissions = await db.select().from(applicationSubmissionsTable);
    const allForms     = await db.select().from(applicationFormsTable);

    const resolvedCandidates = candidates.map((c) => {
      const unit  = c.unitId ? units.find((u) => u.id === c.unitId) : null;
      const prefs = allPrefs
        .filter((p) => p.candidateId === c.id)
        .sort((a, b) => a.preferenceOrder - b.preferenceOrder);
      let specializations = prefs
        .map((p) => allSpecs.find((s) => s.id === p.specialityId)?.name ?? "")
        .filter(Boolean);
      const submission = allSubmissions.find(s => s.email?.toLowerCase() === c.email?.toLowerCase());
      
      let activeSpecializations = specializations;
      if (submission?.specialization) {
        activeSpecializations = parseSpecializationString(submission.specialization);
      }

      const getFormattedSpecialityPrefs = (
        specs: string[],
        centerPreferenceStr: string | null | undefined,
        formData: any,
        customAnswers: any,
        sectionsConfig?: any[]
      ): { spec: string; location: string | null }[] => {
        if (specs.length === 0) return [];

        const prefs: Record<string, string> = {};

        if (centerPreferenceStr) {
          try {
            const parsed = JSON.parse(centerPreferenceStr);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              Object.entries(parsed).forEach(([k, v]) => {
                prefs[k] = Array.isArray(v) ? v.join(", ") : String(v);
              });
            }
          } catch { /* not JSON */ }
        }

        const extractUnitFields = (obj: any) => {
          if (obj && typeof obj === "object") {
            Object.entries(obj).forEach(([key, val]) => {
              if (key.startsWith("unit_") && val) {
                let label = key.replace("unit_", "").replace(/_/g, " ").toUpperCase();
                if (sectionsConfig) {
                  sectionsConfig.forEach((sec: any) => {
                    sec.fields?.forEach((f: any) => {
                      if (f.id === key && f.label) {
                        label = f.label.replace(" Preferred Center", "");
                      }
                    });
                  });
                }
                prefs[label] = Array.isArray(val) ? val.join(", ") : String(val);
              }
            });
          }
        };

        extractUnitFields(formData);
        extractUnitFields(customAnswers);
        if (formData && formData.formData) {
          extractUnitFields(formData.formData);
        }

        const normalize = (str: string): string => {
          return str.toLowerCase().replace(/[^a-z0-9]/g, "");
        };

        const normalizedPrefs: Record<string, string> = {};
        Object.entries(prefs).forEach(([k, v]) => {
          normalizedPrefs[normalize(k)] = v;
          if (k.startsWith("unit_")) {
            normalizedPrefs[normalize(k.substring(5))] = v;
          }
        });

        const result: { spec: string; location: string | null }[] = [];
        specs.forEach(spec => {
          const normSpec = normalize(spec);
          let loc = normalizedPrefs[normSpec];

          if (!loc) {
            const key = Object.keys(normalizedPrefs).find(k => k.includes(normSpec) || normSpec.includes(k));
            if (key) {
              loc = normalizedPrefs[key];
            }
          }

          if (!loc && centerPreferenceStr) {
            const trimmedCp = centerPreferenceStr.trim();
            if (!trimmedCp.startsWith("{") && !trimmedCp.startsWith("[") && trimmedCp !== "0" && trimmedCp.toLowerCase() !== "not applicable") {
              loc = trimmedCp;
            }
          }

          if (loc && (loc.toLowerCase().trim() === "not applicable" || loc.toLowerCase().trim() === "not_applicable")) {
            loc = "";
          }

          result.push({
            spec,
            location: loc ? loc.trim() : null
          });
        });

        return result;
      };

      const form = submission ? allForms.find(f => f.id === submission.formId) : null;
      const caParsed = {
        ...((submission?.formData as Record<string, any>) || {}),
        ...((submission?.customAnswers as Record<string, any>) || {})
      };

      const specPrefs = getFormattedSpecialityPrefs(
        activeSpecializations,
        submission?.centerPreference,
        caParsed,
        submission?.customAnswers,
        form?.sectionsConfig ?? undefined
      );

      const specWithCentersList = specPrefs.map(({ spec, location }) => location ? `${spec}: ${location}` : spec);
      const specWithCentersString = specWithCentersList.length > 0 ? specWithCentersList.join("; ") : activeSpecializations.join(", ");
      const centerPrefsString = specPrefs.filter(p => p.location).map(({ spec, location }) => `${spec}: ${location}`).join("; ") || "N/A";
      const finalSpecializations = specPrefs.map(p => p.spec);

      return {
        id: c.id,
        candidateCode: c.candidateCode,
        fullName:      c.fullName,
        email:         c.email,
        phone:         c.phone        || "N/A",
        dateOfBirth:   formatDOBToStandard(c.dateOfBirth),
        gender:        c.gender       || "N/A",
        qualification: c.qualification || "N/A",
        pgQualifications: submission?.pgQualifications || "N/A",
        collegeName:   c.collegeName  || "N/A",
        address:       c.address      || "N/A",
        centerPreference: centerPrefsString,
        specializations: finalSpecializations,
        specialitiesStringFormatted: specWithCentersString,
        status:        c.status,
        unitName:      unit?.name     || "N/A",
        paymentAmount: (() => {
          if (!submission?.paidAmount) return "N/A";
          const amt = submission.paidAmount > 100000 ? submission.paidAmount / 100 : submission.paidAmount;
          return `Rs. ${amt.toLocaleString("en-IN")}`;
        })(),
        paymentMode:   submission?.paymentMode || "N/A",
        createdAt:     c.createdAt ? new Date(c.createdAt).toLocaleDateString("en-IN") : "N/A",
      };
    });

    const specOrder = [
      "Cornea", "Glaucoma", "IOL Fellowship", "Medical Retina",
      "Oculoplasty", "Pediatric Ophthalmology", "Phaco Refractive", "Vitreo Retina",
    ];

    // Status label map
    const STATUS_LABELS: Record<string, string> = {
      pending:              "Pending",
      approved:             "Approved",
      rejected:             "Rejected",
      interview_completed:  "Interview Completed",
      waitlisted:           "Waitlisted",
      allocated:            "Allocated",
    };

    const mapToExcelRow = (rc: typeof resolvedCandidates[0]) => {
      const specsString = rc.specialitiesStringFormatted;
      const hasRetina   = rc.specializations.some(s => s.toLowerCase().includes("retina"));
      const hasBoth     = hasRetina && rc.specializations.some(s => !s.toLowerCase().includes("retina"));
      const segment     = hasBoth ? "Anterior, Retina" : hasRetina ? "Retina" : "Anterior";
      return {
        "Candidate ID":     rc.candidateCode,
        "Name":             rc.fullName,
        "Email":            rc.email,
        "Phone":            rc.phone,
        "Date of Birth":    rc.dateOfBirth,
        "Gender":           rc.gender,
        "Qualification":    rc.qualification,
        "PG Qualification": rc.pgQualifications,
        "College":          rc.collegeName,
        "Mailing Address":  rc.address,
        "Specialities":     specsString,
        "Retina/Anterior":  segment,
        "Preferred Center": rc.centerPreference,
        "Allotted Unit":    rc.unitName,
        "Status":           STATUS_LABELS[rc.status] ?? rc.status,
        "Payment Amount":   rc.paymentAmount,
        "Payment Mode":     rc.paymentMode,
        "Registration Date": rc.createdAt,
      };
    };

    const wb = XLSX.utils.book_new();

    // General sheet — all candidates
    const generalRows = resolvedCandidates.map(mapToExcelRow);
    const generalWs   = buildStyledSheet(generalRows, "General");
    XLSX.utils.book_append_sheet(wb, generalWs, "General");

    // One sheet per speciality — only approved candidates for speciality sheets
    const approvedResolved = resolvedCandidates.filter(c => c.status === "approved");
    for (const spec of specOrder) {
      const specCandidates = approvedResolved.filter(rc =>
        rc.specializations.some(s => {
          const sN = s.toLowerCase(), spN = spec.toLowerCase();
          return spN === "iol fellowship" ? (sN === "iol" || sN === "iol fellowship") : sN === spN;
        })
      );
      const specRows = specCandidates.map(mapToExcelRow);
      const specWs   = buildStyledSheet(specRows, spec);
      XLSX.utils.book_append_sheet(wb, specWs, spec);
    }

    const buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx", cellStyles: true });
    const today  = new Date().toISOString().split("T")[0];
    res.setHeader("Content-Disposition", `attachment; filename="SAV_Candidates_${today}.xlsx"`);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({ error: error.message || "Failed to export candidates" });
  }
});

router.get("/candidates/me", requireAuth, requireRole("student"), async (req, res) => {
  const [c] = await db.select().from(candidatesTable).where(eq(candidatesTable.userId, req.user!.userId));
  if (!c) { res.status(404).json({ error: "Candidate not found" }); return; }
  res.json(await fullCandidate(c));
});

router.patch("/candidates/me", requireAuth, requireRole("student"), async (req, res) => {
  const [c] = await db.select().from(candidatesTable).where(eq(candidatesTable.userId, req.user!.userId));
  if (!c) { res.status(404).json({ error: "Candidate not found" }); return; }
  const body = req.body as Record<string, string | undefined>;
  const update: Record<string, unknown> = {};
  for (const k of ["fullName", "phone", "dateOfBirth", "gender", "qualification", "collegeName", "address"]) {
    if (body[k] !== undefined) update[k] = body[k];
  }
  const [updated] = await db.update(candidatesTable).set(update).where(eq(candidatesTable.id, c.id)).returning();
  if (!updated) { res.status(500).json({ error: "Failed" }); return; }
  res.json(await fullCandidate(updated));
});

router.patch("/candidates/:candidateId", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator", "exam_coordinator", "doctor"), async (req, res) => {
  const id = Number(req.params["candidateId"]);
  const body = req.body as Record<string, unknown>;
  const allowed = ["status", "fullName", "email", "candidateCode", "phone", "dateOfBirth", "gender", "qualification", "collegeName", "address", "unitId", "mcqScore", "psychometricScore"];
  const update: Record<string, unknown> = {};
  for (const k of allowed) { if (body[k] !== undefined) update[k] = body[k]; }

  // Get current state before update for allocation tracking
  const [before] = await db.select().from(candidatesTable).where(eq(candidatesTable.id, id));
  if (!before) { res.status(404).json({ error: "Not found" }); return; }

  const [updated] = await db.update(candidatesTable).set(update).where(eq(candidatesTable.id, id)).returning();
  if (!updated) { res.status(404).json({ error: "Not found" }); return; }

  // Sync email change with application submissions if updated
  if (body.email && body.email !== before.email) {
    await db.update(applicationSubmissionsTable)
      .set({ email: String(body.email) })
      .where(eq(applicationSubmissionsTable.email, before.email))
      .catch(() => {});
  }

  // Support updating reviewNotes on submission
  if (body.reviewNotes !== undefined) {
    await db.update(applicationSubmissionsTable)
      .set({ reviewNotes: String(body.reviewNotes) })
      .where(sql`${applicationSubmissionsTable.candidateId} = ${id} OR LOWER(TRIM(${applicationSubmissionsTable.email})) = LOWER(TRIM(${updated.email}))`);
  }

  // Sync candidate approval/decision status back to pending submissions so approved candidates leave Pending lists
  if (body.status !== undefined && updated.status !== before.status) {
    const syncSubStatus = updated.status === "rejected"
      ? "rejected"
      : ["approved", "interview_completed", "allocated", "waitlisted"].includes(updated.status)
        ? "approved"
        : null;
    if (syncSubStatus) {
      await db.update(applicationSubmissionsTable)
        .set({ status: syncSubStatus, candidateId: id, reviewedAt: new Date() })
        .where(and(
          sql`(${applicationSubmissionsTable.candidateId} = ${id} OR LOWER(TRIM(${applicationSubmissionsTable.email})) = LOWER(TRIM(${updated.email})))`,
          eq(applicationSubmissionsTable.status, "pending")
        ))
        .catch(() => {});
    }
  }

  // Track seat matrix: increment on → allocated, decrement on allocated →
  const oldStatus = before.status;
  const newStatus = updated.status;
  if (newStatus !== oldStatus && (newStatus === "allocated" || oldStatus === "allocated")) {
    const delta = newStatus === "allocated" ? 1 : -1;
    const allUnits = await db.select().from(unitsTable);
    const unitObj = updated.unitId ? allUnits.find((u) => u.id === updated.unitId) : null;
    const unitName = unitObj?.name ?? null;
    let specialityName: string | null = null;
    
    // Extract speciality from reviewNotes if formatted like "Allocated to X"
    if (body.reviewNotes && typeof body.reviewNotes === 'string' && body.reviewNotes.startsWith('Allocated to ')) {
      specialityName = body.reviewNotes.replace('Allocated to ', '').trim();
    } else {
      const prefs = await db.select().from(candidatePreferencesTable).where(eq(candidatePreferencesTable.candidateId, id));
      const firstPref = prefs.sort((a, b) => a.preferenceOrder - b.preferenceOrder)[0];
      if (firstPref) {
        const [spec] = await db.select().from(specialitiesTable).where(eq(specialitiesTable.id, firstPref.specialityId));
        specialityName = spec?.name ?? null;
      }
    }
    
    if (unitName && specialityName) {
      await db.execute(sql`
        INSERT INTO seat_matrix_entries (speciality, unit_name, total_seats, allocated_seats)
        VALUES (${specialityName}, ${unitName}, 0, ${delta > 0 ? 1 : 0})
        ON CONFLICT (speciality, unit_name) DO UPDATE
          SET allocated_seats = GREATEST(0, seat_matrix_entries.allocated_seats + ${delta}), updated_at = NOW()
      `);
    }
  }

  const allUnits = await db.select().from(unitsTable);
  const unit = updated.unitId ? allUnits.find((u) => u.id === updated.unitId) : null;
  res.json({ id: updated.id, candidateCode: updated.candidateCode, fullName: updated.fullName, email: updated.email, phone: updated.phone, unitId: updated.unitId, unitName: unit?.name ?? null, status: updated.status });
});

router.post("/candidates", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator"), async (req, res) => {
  const { fullName, email, phone, gender, qualification, collegeName, address, unitId, pgQualifications, centerPreference, specialityIds } = req.body as {
    fullName: string; email: string; phone?: string; gender?: string; qualification?: string; collegeName?: string; address?: string; unitId?: number;
    pgQualifications?: string; centerPreference?: string; specialityIds?: number[];
  };
  if (!fullName || !email) { res.status(400).json({ error: "fullName and email required" }); return; }
  
  const cleanEmail = email.toLowerCase().trim();
  const existing = await db
    .select()
    .from(candidatesTable)
    .where(sql`LOWER(TRIM(${candidatesTable.email})) = ${cleanEmail}`);
  if (existing.length > 0) {
    res.status(400).json({ error: "Candidate with this email already exists" });
    return;
  }

  const count = await db.select().from(candidatesTable);
  const candidateCode = `CAND-2026-${String(count.length + 1).padStart(3, "0")}`;
  const [c] = await db.insert(candidatesTable).values({
    candidateCode, fullName, email: cleanEmail, phone: phone ?? null,
    gender: gender ?? null, qualification: qualification ?? null, collegeName: collegeName ?? null,
    address: address ?? null, unitId: unitId ?? null, status: "pending",
  }).returning();
  if (!c) { res.status(500).json({ error: "Failed" }); return; }

  // Insert candidate speciality preferences & applications
  const specialityNames: string[] = [];
  const uniqueSpecIds = Array.isArray(specialityIds) ? Array.from(new Set(specialityIds.map(Number).filter((x) => x > 0))) : [];
  if (uniqueSpecIds.length > 0) {
    const specs = await db.select().from(specialitiesTable);
    let order = 1;
    for (const specId of uniqueSpecIds) {
      const spec = specs.find((s) => s.id === specId);
      if (spec) {
        specialityNames.push(spec.name);
        await db.insert(candidatePreferencesTable).values({
          candidateId: c.id,
          specialityId: spec.id,
          preferenceOrder: order++,
        }).onConflictDoNothing();

        // Insert into applicationsTable for relational specialization mapping
        const prefix = spec.code ? spec.code.toUpperCase() : "GEN";
        const year = 2026;
        const countResult = await db.execute(sql`
          SELECT COUNT(*)::int as count FROM applications WHERE speciality_id = ${spec.id} AND hall_ticket_number IS NOT NULL
        `);
        const seq = Number(countResult.rows[0]?.count ?? 0) + 1;
        const hallTicketNumber = `${prefix}-${year}-${String(seq).padStart(3, "0")}`;

        await db.insert(applicationsTable).values({
          candidateId: c.id,
          specialityId: spec.id,
          hallTicketNumber,
          status: "approved",
        });
      }
    }
  }

  // Create a corresponding stub submission in application_submissions table to ensure qualifications, center preferences, and LORs display perfectly
  const activeForms = await db.select().from(applicationFormsTable).where(eq(applicationFormsTable.isActive, true));
  const formId = activeForms[0]?.id ?? 1;

  await db.insert(applicationSubmissionsTable).values({
    candidateId: c.id,
    formId,
    fullName: c.fullName,
    email: cleanEmail,
    phone: c.phone,
    permanentAddress: c.address,
    degree: c.qualification,
    medicalCollege: c.collegeName,
    pgQualifications: pgQualifications || null,
    centerPreference: centerPreference || null,
    specialization: specialityNames.length > 0 ? JSON.stringify(specialityNames) : null,
    status: "approved",
    readyForReview: true,
    source: "manual",
  });

  res.json({ id: c.id, candidateCode: c.candidateCode, fullName: c.fullName, email: c.email, phone: c.phone, unitId: c.unitId, unitName: null, status: c.status });
});

// CEC or admin: update MCQ / psychometric / VIVA scores (+ optionally assign to panel queue)
// Helper function to recalculate candidate completion status
export async function recalculateCandidateStatus(candidateId: number): Promise<void> {
  const [cand] = await db.select().from(candidatesTable).where(eq(candidatesTable.id, candidateId));
  if (!cand) return;

  // If candidate has an explicit outcome, never automatically demote or change
  if (cand.status === "allocated" || cand.status === "waitlisted" || cand.status === "rejected") return;

  const apps = await db.select().from(applicationsTable).where(eq(applicationsTable.candidateId, candidateId));
  const scores = await db.select().from(interviewScoresTable).where(eq(interviewScoresTable.candidateId, candidateId));
  const mmMembers = await db
    .select({ doctorId: interviewPanelMembersTable.doctorId })
    .from(interviewPanelMembersTable)
    .innerJoin(interviewPanelsTable, eq(interviewPanelMembersTable.panelId, interviewPanelsTable.id))
    .where(eq(interviewPanelsTable.isMindMatter, true));
  const mmDoctorIds = new Set(mmMembers.map((m) => m.doctorId));
  const vivaScores = scores.filter((s) => s.specialityId !== null && !mmDoctorIds.has(s.doctorId));

  if (apps.length === 0) {
    if (vivaScores.length > 0) {
      await db.update(candidatesTable).set({ status: "interview_completed" }).where(eq(candidatesTable.id, candidateId));
    }
    return;
  }

  let allSpecialtiesCompleted = true;
  for (const app of apps) {
    const hasScore = vivaScores.some((s) => s.specialityId === app.specialityId);
    if (!hasScore) {
      allSpecialtiesCompleted = false;
      // Mark individual specialization application status
      if (app.status === "completed") {
        await db.update(applicationsTable).set({ status: "approved" }).where(eq(applicationsTable.id, app.id));
      }
    } else {
      if (app.status !== "completed") {
        await db.update(applicationsTable).set({ status: "completed" }).where(eq(applicationsTable.id, app.id));
      }
    }
  }

  // Only complete candidate overall interview status when all applied specialities have speciality viva scores (Mind Matter alone does not complete Viva)
  const overallCompleted = allSpecialtiesCompleted;

  if (overallCompleted) {
    await db.update(candidatesTable).set({ status: "interview_completed" }).where(eq(candidatesTable.id, candidateId));
  } else {
    if (cand.status === "interview_completed") {
      await db.update(candidatesTable).set({ status: "approved" }).where(eq(candidatesTable.id, candidateId));
    }
  }
}

// CEC or admin: update MCQ / psychometric / VIVA scores (+ optionally assign to panel queue)
router.patch("/candidates/:candidateId/marks", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator"), async (req, res) => {
  try {
    const id = Number(req.params["candidateId"]);
    const { mcqScore, commonScore, specialityPartScore, psychometricScore, vivaScore, specialityId, panelId, targetDoctorId } = req.body as { 
      mcqScore?: number | null;
      commonScore?: number | null;
      specialityPartScore?: number | null;
      psychometricScore?: number | null; 
      vivaScore?: number | null;
      specialityId?: number | null;
      panelId?: number | null;
      targetDoctorId?: number | null;
    };
    
    const targetSpecRow = specialityId
      ? (await db.select().from(specialitiesTable).where(eq(specialitiesTable.id, specialityId)))[0]
      : undefined;
    const rubric = getSpecialityRubric(targetSpecRow?.name);
    const vivaMaxAllowed = targetSpecRow ? rubric.vivaMax : 75;
    const mcqMaxAllowed = targetSpecRow ? rubric.mcqMax : 40;

    // Validations
    if (vivaScore !== undefined && vivaScore !== null) {
      if (vivaScore < 0 || vivaScore > vivaMaxAllowed) {
        res.status(400).json({ error: `VIVA score${targetSpecRow ? ` for ${targetSpecRow.name}` : ""} must be between 0 and ${vivaMaxAllowed}.` });
        return;
      }
    }
    if (commonScore !== undefined && commonScore !== null) {
      if (!rubric.mcqCommonMax) {
        res.status(400).json({ error: `${targetSpecRow?.name || "This speciality"} does not use split Common/Speciality MCQ.` });
        return;
      }
      if (commonScore < 0 || commonScore > rubric.mcqCommonMax) {
        res.status(400).json({ error: `Common MCQ score must be between 0 and ${rubric.mcqCommonMax}.` });
        return;
      }
    }
    if (specialityPartScore !== undefined && specialityPartScore !== null) {
      if (!rubric.hasSplitMcq) {
        res.status(400).json({ error: `${targetSpecRow?.name || "This speciality"} does not have a 15-mark Speciality MCQ section.` });
        return;
      }
      if (specialityPartScore < 0 || specialityPartScore > rubric.mcqSpecMax) {
        res.status(400).json({ error: `Speciality MCQ score must be between 0 and ${rubric.mcqSpecMax}.` });
        return;
      }
    }
    if (mcqScore !== undefined && mcqScore !== null) {
      if (mcqScore < 0 || mcqScore > mcqMaxAllowed) {
        res.status(400).json({ error: `MCQ score${targetSpecRow ? ` for ${targetSpecRow.name}` : ""} must be between 0 and ${mcqMaxAllowed} (no negative marking).` });
        return;
      }
    }
    if (psychometricScore !== undefined && psychometricScore !== null) {
      if (psychometricScore < 0 || psychometricScore > 10) {
        res.status(400).json({ error: "Mind Mapping score must be between 0 and 10." });
        return;
      }
    }

    const [candBefore] = await db.select().from(candidatesTable).where(eq(candidatesTable.id, id));
    if (!candBefore) { res.status(404).json({ error: "Candidate not found." }); return; }
    if (candBefore.isAbsent && (mcqScore != null || commonScore != null || specialityPartScore != null || psychometricScore != null || vivaScore != null)) {
      res.status(400).json({ error: "Candidate is marked Absent. Super Admin must restore them to Present before entering marks." });
      return;
    }

    const update: Record<string, unknown> = {};
    if (mcqScore !== undefined || commonScore !== undefined || specialityPartScore !== undefined) {
      if (specialityId) {
        let effectiveMcq: number | null = mcqScore ?? null;
        let nextCommon: number | null = rubric.mcqMax === 25 && mcqScore != null ? mcqScore : null;
        let nextSpecPart: number | null = null;
        if (commonScore !== undefined || specialityPartScore !== undefined) {
          const [existingMcq] = await db.select().from(candidateMcqScoresTable).where(
            and(
              eq(candidateMcqScoresTable.candidateId, id),
              eq(candidateMcqScoresTable.specialityId, specialityId)
            )
          );
          nextCommon = commonScore !== undefined ? commonScore : (existingMcq?.commonScore != null ? Number(existingMcq.commonScore) : null);
          nextSpecPart = specialityPartScore !== undefined ? specialityPartScore : (existingMcq?.specialityPartScore != null ? Number(existingMcq.specialityPartScore) : null);
          effectiveMcq = (nextCommon === null && nextSpecPart === null)
            ? null
            : Math.round(((nextCommon ?? 0) + (nextSpecPart ?? 0)) * 10) / 10;
        }
        if (effectiveMcq === null) {
          await db.delete(candidateMcqScoresTable).where(
            and(
              eq(candidateMcqScoresTable.candidateId, id),
              eq(candidateMcqScoresTable.specialityId, specialityId)
            )
          );
        } else {
          await db.execute(sql`
            INSERT INTO candidate_mcq_scores (candidate_id, speciality_id, score, common_score, speciality_part_score, max_score, entered_by, updated_at)
            VALUES (${id}, ${specialityId}, ${effectiveMcq}, ${nextCommon}, ${nextSpecPart}, ${mcqMaxAllowed}, ${req.user!.userId}, NOW())
            ON CONFLICT (candidate_id, speciality_id)
            DO UPDATE SET score = EXCLUDED.score, common_score = EXCLUDED.common_score, speciality_part_score = EXCLUDED.speciality_part_score, max_score = EXCLUDED.max_score, entered_by = EXCLUDED.entered_by, updated_at = NOW()
          `);
        }
        const candPrefs = await db.select().from(candidatePreferencesTable)
          .where(eq(candidatePreferencesTable.candidateId, id))
          .orderBy(candidatePreferencesTable.preferenceOrder);
        // Preserve existing legacy mcq_score onto any other applied specialities before syncing primary column
        if (candBefore.mcqScore != null && candBefore.mcqScore.trim() !== "") {
          const priorNum = Number(candBefore.mcqScore);
          if (!isNaN(priorNum)) {
            for (const cp of candPrefs) {
              if (cp.specialityId === specialityId) continue;
              await db.execute(sql`
                INSERT INTO candidate_mcq_scores (candidate_id, speciality_id, score, max_score, entered_by, updated_at)
                VALUES (${id}, ${cp.specialityId}, ${priorNum}, 40, ${req.user!.userId}, NOW())
                ON CONFLICT (candidate_id, speciality_id) DO NOTHING
              `);
            }
          }
        }
        if (candPrefs.length <= 1 || candPrefs[0]?.specialityId === specialityId) {
          update["mcqScore"] = effectiveMcq !== null ? String(effectiveMcq) : null;
        }
      } else {
        update["mcqScore"] = mcqScore != null ? String(mcqScore) : null;
      }
    }
    if (psychometricScore !== undefined) update["psychometricScore"] = psychometricScore !== null ? String(psychometricScore) : null;
    
    const [updated] = await db.update(candidatesTable).set(update).where(eq(candidatesTable.id, id)).returning();
    if (!updated) { res.status(404).json({ error: "Not found" }); return; }

    const ipAddress = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "127.0.0.1").split(",")[0]!.trim();

    // Audit logs for MCQ and psychometric changes
    if (mcqScore !== undefined && String(mcqScore) !== String(candBefore.mcqScore)) {
      await db.insert(auditLogsTable).values({
        userId: req.user!.userId,
        userEmail: req.user!.email,
        userName: req.user!.email,
        action: "MARK_MODIFY",
        details: `Updated MCQ Score for candidate ${candBefore.fullName} (${candBefore.candidateCode}) from ${candBefore.mcqScore ?? "N/A"} to ${mcqScore ?? "N/A"}`,
        ipAddress,
      });
    }

    if (psychometricScore !== undefined && String(psychometricScore) !== String(candBefore.psychometricScore)) {
      await db.insert(auditLogsTable).values({
        userId: req.user!.userId,
        userEmail: req.user!.email,
        userName: req.user!.email,
        action: "MARK_MODIFY",
        details: `Updated Mind Mapping Score for candidate ${candBefore.fullName} (${candBefore.candidateCode}) from ${candBefore.psychometricScore ?? "N/A"} to ${psychometricScore ?? "N/A"}`,
        ipAddress,
      });
    }

    // Keep Mind Matter interviewScoresTable rows in sync with candidatesTable.psychometricScore
    if (psychometricScore !== undefined) {
      const existingMmRows = await db.select().from(interviewScoresTable).where(
        and(
          eq(interviewScoresTable.candidateId, id),
          sql`(speciality_id IS NULL OR doctor_id IN (SELECT doctor_id FROM interview_panel_members WHERE panel_id IN (SELECT id FROM interview_panels WHERE is_mind_matter = TRUE)))`
        )
      );
      if (psychometricScore === null) {
        if (existingMmRows.length > 0) {
          await db.delete(interviewScoresTable).where(inArray(interviewScoresTable.id, existingMmRows.map((r) => r.id)));
        }
      } else if (existingMmRows.length > 0) {
        await db.update(interviewScoresTable).set({
          score: psychometricScore,
          submittedAt: new Date(),
          lastModifiedBy: req.user!.userId,
          lastModifiedAt: new Date(),
        }).where(eq(interviewScoresTable.id, existingMmRows[0]!.id));
      }
    }

    // Update or insert direct VIVA score if provided
    if (vivaScore !== undefined) {
      let docId = req.user!.userId;
      if (targetDoctorId && (req.user!.role === "super_admin" || req.user!.role === "program_admin" || req.user!.role === "central_exam_coordinator")) {
        docId = Number(targetDoctorId);
      }

      // We map to the selected specialityId or fallback to the candidate's first preference
      let targetSpecId = specialityId;
      if (!targetSpecId) {
        const [firstPref] = await db.select().from(candidatePreferencesTable)
          .where(eq(candidatePreferencesTable.candidateId, id))
          .orderBy(candidatePreferencesTable.preferenceOrder);
        if (firstPref) {
          targetSpecId = firstPref.specialityId;
        }
      }

      if (targetSpecId) {
        let finalDocId = docId;
        if (!targetDoctorId) {
          const specPanelDoctor = await db.execute(sql`
            SELECT doctor_id FROM interview_panel_members ipm
            JOIN interview_panels ip ON ip.id = ipm.panel_id
            WHERE ip.speciality_id = ${targetSpecId} AND ip.is_active = TRUE
            LIMIT 1
          `);
          if (specPanelDoctor.rows[0]) {
            finalDocId = Number((specPanelDoctor.rows[0] as any).doctor_id);
          }
        }

        const [doc] = await db.select().from(usersTable).where(eq(usersTable.id, finalDocId));
        const doctorName = doc?.fullName ?? `Doctor ID ${finalDocId}`;

        const [spec] = await db.select().from(specialitiesTable).where(eq(specialitiesTable.id, targetSpecId));
        const specName = spec?.name ?? `Specialty ID ${targetSpecId}`;

        // Get any existing Viva score for this specialty (excluding Mind Matters panel scores)
        const existingScores = await db.select().from(interviewScoresTable)
          .where(and(
            eq(interviewScoresTable.candidateId, id),
            eq(interviewScoresTable.specialityId, targetSpecId),
            sql`doctor_id NOT IN (SELECT doctor_id FROM interview_panel_members WHERE panel_id IN (SELECT id FROM interview_panels WHERE is_mind_matter = TRUE))`
          ));
        const existing = existingScores[0];

        const now = new Date();

        if (vivaScore === null) {
          if (existing) {
            await db.delete(interviewScoresTable).where(eq(interviewScoresTable.id, existing.id));
            
            await db.insert(auditLogsTable).values({
              userId: req.user!.userId,
              userEmail: req.user!.email,
              action: "MARK_MODIFY",
              details: `Deleted Specialty ${specName} Viva score entered by Doctor ${doctorName} for candidate ${candBefore.fullName} (${candBefore.candidateCode})`,
              ipAddress,
            });
          }
        } else {
          if (existing) {
            await db.update(interviewScoresTable)
              .set({ 
                score: vivaScore, 
                submittedAt: now,
                lastModifiedBy: req.user!.userId,
                lastModifiedAt: now
              })
              .where(eq(interviewScoresTable.id, existing.id));

            await db.insert(auditLogsTable).values({
              userId: req.user!.userId,
              userEmail: req.user!.email,
              action: "MARK_MODIFY",
              details: `Updated Specialty ${specName} Viva score for candidate ${candBefore.fullName} (${candBefore.candidateCode}) entered by Doctor ${doctorName} from ${existing.score} to ${vivaScore}`,
              ipAddress,
            });
          } else {
            await db.insert(interviewScoresTable).values({
              candidateId: id,
              doctorId: finalDocId,
              specialityId: targetSpecId,
              score: vivaScore,
              remarks: "Coordinator Direct Entry",
              enteredBy: req.user!.userId,
              enteredAt: now,
              lastModifiedBy: req.user!.userId,
              lastModifiedAt: now
            });

            await db.insert(auditLogsTable).values({
              userId: req.user!.userId,
              userEmail: req.user!.email,
              action: "MARK_ENTRY",
              details: `Directly entered Specialty ${specName} Viva score (${vivaScore}) for candidate ${candBefore.fullName} (${candBefore.candidateCode}) attributed to Doctor ${doctorName}`,
              ipAddress,
            });
          }
        }
      }
    }

    // Recalculate status dynamically
    await recalculateCandidateStatus(id);

    // Optionally add to panel queue
    if (panelId) {
      const [maxRow] = (await db.execute(sql`
        SELECT COALESCE(MAX(queue_position), -1) as max_pos FROM panel_queue WHERE panel_id = ${panelId}
      `)).rows as Array<Record<string, unknown>>;
      const nextPos = Number(maxRow!["max_pos"]) + 1;
      await db.execute(sql`
        INSERT INTO panel_queue (panel_id, candidate_id, queue_position, status)
        VALUES (${panelId}, ${id}, ${nextPos}, 'waiting')
        ON CONFLICT (panel_id, candidate_id) DO NOTHING
      `);
    }

    const updatedAny = updated as any;
    res.json({ 
      id: updated.id, 
      mcqScore: updatedAny.mcqScore != null ? Number(updatedAny.mcqScore) : null, 
      psychometricScore: updatedAny.psychometricScore != null ? Number(updatedAny.psychometricScore) : null 
    });
  } catch (err: any) {
    console.error("[candidates-marks-patch] error:", err);
    res.status(500).json({ error: err.message || "An unexpected database error occurred while updating marks." });
  }
});

// Admin / Coordinator: Batch manual MCQ marks entry (supports per-speciality /25, split 25+15, and /40 MCQs)
router.post("/candidates/batch-mcq-marks", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator", "exam_coordinator"), async (req, res) => {
  try {
    const { updates } = req.body as {
      updates: Array<{
        candidateId: number;
        specialityId?: number | null;
        mcqScore?: number | null;
        commonScore?: number | null;
        specialityPartScore?: number | null;
      }>;
    };
    if (!Array.isArray(updates) || updates.length === 0) {
      return res.status(400).json({ error: "Invalid updates array." });
    }

    const allSpecs = await db.select().from(specialitiesTable);
    const specsMap = new Map(allSpecs.map((s) => [s.id, s]));
    const targetCandidateIds = Array.from(new Set(updates.map((u) => Number(u.candidateId)).filter((n) => !isNaN(n) && n > 0)));
    const [allCandPrefs, existingMcqRows] = targetCandidateIds.length > 0
      ? await Promise.all([
          db.select().from(candidatePreferencesTable).where(inArray(candidatePreferencesTable.candidateId, targetCandidateIds)),
          db.select().from(candidateMcqScoresTable).where(inArray(candidateMcqScoresTable.candidateId, targetCandidateIds)),
        ])
      : [[], []];
    const existingMcqMap = new Map<string, typeof existingMcqRows[0]>();
    for (const r of existingMcqRows) existingMcqMap.set(`${r.candidateId}:${r.specialityId}`, r);
    const prefsByCand = new Map<number, typeof allCandPrefs>();
    for (const p of allCandPrefs) {
      if (!prefsByCand.has(p.candidateId)) prefsByCand.set(p.candidateId, []);
      prefsByCand.get(p.candidateId)!.push(p);
    }

    const now = new Date();
    const userId = req.user!.userId;
    const ipAddress = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "127.0.0.1").split(",")[0]!.trim();
    let updatedCount = 0;

    for (const item of updates) {
      const specId = item.specialityId ? Number(item.specialityId) : null;
      const spec = specId ? specsMap.get(specId) : undefined;
      const rubric = getSpecialityRubric(spec?.name);
      const mcqMaxAllowed = spec ? rubric.mcqMax : 40;

      if (item.commonScore !== undefined && item.commonScore !== null) {
        if (spec && !rubric.mcqCommonMax) {
          return res.status(400).json({ error: `${spec.name} does not use Common /25 MCQ.` });
        }
        if (item.commonScore < 0 || item.commonScore > 25) {
          return res.status(400).json({ error: `Common MCQ score for candidate #${item.candidateId} must be between 0 and 25.` });
        }
      }
      if (item.specialityPartScore !== undefined && item.specialityPartScore !== null) {
        if (spec && !rubric.hasSplitMcq) {
          return res.status(400).json({ error: `${spec.name} does not use a 15-mark Speciality MCQ section.` });
        }
        if (item.specialityPartScore < 0 || item.specialityPartScore > 15) {
          return res.status(400).json({ error: `Speciality MCQ score for candidate #${item.candidateId} must be between 0 and 15.` });
        }
      }

      const existingRow = specId ? existingMcqMap.get(`${item.candidateId}:${specId}`) : undefined;
      const hasSplitFields = item.commonScore !== undefined || item.specialityPartScore !== undefined;
      let effectiveScore: number | null = item.mcqScore ?? null;
      let nextCommon: number | null = rubric.mcqMax === 25 && item.mcqScore != null ? item.mcqScore : null;
      let nextSpecPart: number | null = null;
      if (hasSplitFields) {
        nextCommon = item.commonScore !== undefined
          ? item.commonScore
          : (existingRow?.commonScore != null ? Number(existingRow.commonScore) : null);
        nextSpecPart = item.specialityPartScore !== undefined
          ? item.specialityPartScore
          : (existingRow?.specialityPartScore != null ? Number(existingRow.specialityPartScore) : null);
        effectiveScore = (nextCommon === null && nextSpecPart === null)
          ? null
          : Math.round(((nextCommon ?? 0) + (nextSpecPart ?? 0)) * 10) / 10;
      }

      if (effectiveScore !== null && effectiveScore !== undefined) {
        if (effectiveScore < 0 || effectiveScore > mcqMaxAllowed) {
          return res.status(400).json({
            error: `MCQ score for candidate #${item.candidateId}${spec ? ` (${spec.name})` : ""} must be between 0 and ${mcqMaxAllowed} (no negative marking).`,
          });
        }
      }

      const [cand] = await db.select().from(candidatesTable).where(eq(candidatesTable.id, item.candidateId));
      if (cand) {
        if (cand.isAbsent && effectiveScore !== null && effectiveScore !== undefined) {
          return res.status(400).json({ error: `${cand.fullName} (${cand.candidateCode}) is marked Absent. Restore to Present (Super Admin) before entering MCQ marks.` });
        }
        const newScoreStr = effectiveScore !== null && effectiveScore !== undefined ? String(effectiveScore) : null;

        if (specId) {
          if (effectiveScore === null || effectiveScore === undefined) {
            await db.delete(candidateMcqScoresTable).where(
              and(
                eq(candidateMcqScoresTable.candidateId, item.candidateId),
                eq(candidateMcqScoresTable.specialityId, specId)
              )
            );
          } else {
            await db.execute(sql`
              INSERT INTO candidate_mcq_scores (candidate_id, speciality_id, score, common_score, speciality_part_score, max_score, entered_by, updated_at)
              VALUES (${item.candidateId}, ${specId}, ${effectiveScore}, ${nextCommon}, ${nextSpecPart}, ${mcqMaxAllowed}, ${userId}, NOW())
              ON CONFLICT (candidate_id, speciality_id)
              DO UPDATE SET score = EXCLUDED.score, common_score = EXCLUDED.common_score, speciality_part_score = EXCLUDED.speciality_part_score, max_score = EXCLUDED.max_score, entered_by = EXCLUDED.entered_by, updated_at = NOW()
            `);
          }
          const candPrefs = (prefsByCand.get(item.candidateId) || []).sort((a, b) => a.preferenceOrder - b.preferenceOrder);
          // Preserve prior legacy candidates.mcq_score on sibling specialities before updating primary column
          if (cand.mcqScore != null && cand.mcqScore.trim() !== "") {
            const priorNum = Number(cand.mcqScore);
            if (!isNaN(priorNum)) {
              for (const cp of candPrefs) {
                if (cp.specialityId === specId) continue;
                await db.execute(sql`
                  INSERT INTO candidate_mcq_scores (candidate_id, speciality_id, score, max_score, entered_by, updated_at)
                  VALUES (${item.candidateId}, ${cp.specialityId}, ${priorNum}, 40, ${userId}, NOW())
                  ON CONFLICT (candidate_id, speciality_id) DO NOTHING
                `);
              }
            }
          }
          if (candPrefs.length <= 1 || candPrefs[0]?.specialityId === specId) {
            await db.update(candidatesTable)
              .set({ mcqScore: newScoreStr, updatedAt: now })
              .where(eq(candidatesTable.id, item.candidateId));
          }
        } else {
          await db.update(candidatesTable)
            .set({ mcqScore: newScoreStr, updatedAt: now })
            .where(eq(candidatesTable.id, item.candidateId));
        }

        await db.execute(sql`
          UPDATE batch_candidates 
          SET mcq_score = ${effectiveScore} 
          WHERE candidate_id = ${item.candidateId}
        `).catch(() => {});

        await db.insert(auditLogsTable).values({
          userId,
          userEmail: req.user!.email,
          userName: (req.user as any)?.fullName || req.user!.email,
          action: "MARK_MODIFY",
          tableName: specId ? "candidate_mcq_scores" : "candidates",
          recordId: item.candidateId,
          details: `Batch entered${spec ? ` ${spec.name}` : ""} MCQ score for ${cand.fullName} (${cand.candidateCode}): ${newScoreStr ?? "Cleared"} (Max ${mcqMaxAllowed})`,
          ipAddress,
        } as any).catch(() => {});
        updatedCount++;
      }
    }

    res.json({ success: true, updatedCount });
  } catch (err: any) {
    console.error("[candidates-batch-mcq-marks] error:", err);
    res.status(500).json({ error: "Failed to update MCQ scores: " + err.message });
  }
});

// Super Admin ONLY: Mark candidate as Absent (or restore to Present)
router.patch("/candidates/:candidateId/absent", requireAuth, requireRole("super_admin"), async (req, res) => {
  try {
    const candidateId = Number(req.params["candidateId"]);
    if (!candidateId || isNaN(candidateId)) {
      return res.status(400).json({ error: "Invalid candidate ID." });
    }
    const { isAbsent, reason } = req.body as { isAbsent: boolean; reason?: string };
    const markAbsent = Boolean(isAbsent);
    const [cand] = await db.select().from(candidatesTable).where(eq(candidatesTable.id, candidateId));
    if (!cand) {
      return res.status(404).json({ error: "Candidate not found." });
    }

    const now = new Date();
    const cleanReason = markAbsent ? (reason?.trim() || "Marked Absent by Super Admin") : null;
    await db
      .update(candidatesTable)
      .set({
        isAbsent: markAbsent,
        absentReason: cleanReason,
        absentMarkedBy: markAbsent ? req.user!.userId : null,
        absentMarkedAt: markAbsent ? now : null,
        updatedAt: now,
      })
      .where(eq(candidatesTable.id, candidateId));

    // Reflect absence in interview panel queues without deleting entered history
    if (markAbsent) {
      await db.execute(sql`
        UPDATE panel_queue SET status = 'absent' WHERE candidate_id = ${candidateId} AND status != 'done'
      `).catch(() => {});
    } else {
      await db.execute(sql`
        UPDATE panel_queue SET status = 'waiting' WHERE candidate_id = ${candidateId} AND status = 'absent'
      `).catch(() => {});
    }

    const ipAddress = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "127.0.0.1").split(",")[0]!.trim();
    await db.insert(auditLogsTable).values({
      userId: req.user!.userId,
      userEmail: req.user!.email,
      userName: (req.user as any)?.fullName || req.user!.email,
      action: markAbsent ? "MARK_CANDIDATE_ABSENT" : "RESTORE_CANDIDATE_PRESENT",
      tableName: "candidates",
      recordId: candidateId,
      details: markAbsent
        ? `Marked ${cand.fullName} (${cand.candidateCode}) ABSENT${cleanReason ? `: ${cleanReason}` : ""}`
        : `Restored ${cand.fullName} (${cand.candidateCode}) to PRESENT`,
      ipAddress,
    } as any).catch(() => {});

    res.json({
      success: true,
      candidateId,
      isAbsent: markAbsent,
      absentReason: cleanReason,
      absentMarkedAt: markAbsent ? now.toISOString() : null,
    });
  } catch (err: any) {
    console.error("[candidates-absent] error:", err);
    res.status(500).json({ error: "Failed to update absent status: " + err.message });
  }
});

// Doctor / Coordinator: unified interview assessment, remarks, and selection outcome
router.post("/candidates/:candidateId/doctor-marks", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator", "exam_coordinator", "doctor"), async (req, res) => {
  try {
    const candidateId = Number(req.params["candidateId"]);
    const { psychometricScore, specialityScores, status, unitId, reviewNotes, specialityId: bodySpecId, isMindMatterPanel } = req.body as {
      psychometricScore?: number | null;
      specialityScores?: Array<{ specialityId: number; score?: number | null; remarks?: string }>;
      status?: string;
      unitId?: number | null;
      reviewNotes?: string;
      specialityId?: number;
      isMindMatterPanel?: boolean;
    };

    const [cand] = await db.select().from(candidatesTable).where(eq(candidatesTable.id, candidateId));
    if (!cand) {
      return res.status(404).json({ error: "Candidate not found." });
    }
    if (cand.isAbsent) {
      return res.status(400).json({ error: "Candidate is marked Absent. Super Admin must restore them to Present before entering interview marks." });
    }

    const userId = req.user!.userId;
    const isDoctorRole = req.user!.role === "doctor";
    const now = new Date();
    let updatedMindMatter = false;
    const scoredSpecIds: number[] = [];

    // Resolve Mind Matter doctors to keep Speciality Viva queries isolated from MM evaluations
    const mmMembers = await db
      .select({ doctorId: interviewPanelMembersTable.doctorId })
      .from(interviewPanelMembersTable)
      .innerJoin(interviewPanelsTable, eq(interviewPanelMembersTable.panelId, interviewPanelsTable.id))
      .where(eq(interviewPanelsTable.isMindMatter, true));
    const mmDoctorIds = new Set(mmMembers.map((m) => m.doctorId));

    // 1. Optional Psychometry / Mind Matter Score (if provided, max 10)
    if (psychometricScore !== undefined) {
      if (psychometricScore !== null && (psychometricScore < 0 || psychometricScore > 10)) {
        return res.status(400).json({ error: "Psychometry / Mind Matter score must be between 0 and 10." });
      }
      await db.update(candidatesTable)
        .set({ psychometricScore: psychometricScore !== null ? String(psychometricScore) : null })
        .where(eq(candidatesTable.id, candidateId));

      if (psychometricScore !== null) {
        updatedMindMatter = true;
        const existingMm = await db.select().from(interviewScoresTable).where(
          and(
            eq(interviewScoresTable.candidateId, candidateId),
            sql`speciality_id IS NULL`
          )
        );
        if (existingMm.length > 0) {
          await db.update(interviewScoresTable).set({
            score: psychometricScore,
            doctorId: userId,
            submittedAt: now,
            lastModifiedBy: userId,
            lastModifiedAt: now,
          }).where(eq(interviewScoresTable.id, existingMm[0]!.id));
        } else {
          await db.insert(interviewScoresTable).values({
            candidateId,
            doctorId: userId,
            specialityId: null,
            score: psychometricScore,
            remarks: "Mind Matter Station Evaluation",
            enteredBy: userId,
            enteredAt: now,
            lastModifiedBy: userId,
            lastModifiedAt: now,
            submittedAt: now,
          });
        }
      }
    }

    // 2. Speciality Assessment & Remarks (one consensus panel score per speciality: 60 or 75 max depending on speciality)
    if (Array.isArray(specialityScores) && specialityScores.length > 0) {
      const allSpecsList = await db.select().from(specialitiesTable);
      const specNameMap = new Map(allSpecsList.map((s) => [s.id, s.name]));
      for (const item of specialityScores) {
        if (bodySpecId && item.specialityId !== bodySpecId) continue;
        const specName = specNameMap.get(item.specialityId);
        const vivaMaxAllowed = getVivaMaxForSpec(specName);
        const hasScore = typeof item.score === "number" && !isNaN(item.score);
        if (hasScore && (item.score! < 0 || item.score! > vivaMaxAllowed)) {
          return res.status(400).json({
            error: `Viva score for ${specName || "speciality"} must be between 0 and ${vivaMaxAllowed} marks.`,
          });
        }
        const existingAll = await db.select().from(interviewScoresTable).where(
          and(
            eq(interviewScoresTable.candidateId, candidateId),
            eq(interviewScoresTable.specialityId, item.specialityId)
          )
        );
        const existing = existingAll.filter((s) => !mmDoctorIds.has(s.doctorId));

        if (!hasScore) {
          // Only update remarks if an evaluation row already exists; never insert a synthetic 0 score
          if (existing.length > 0 && item.remarks !== undefined) {
            await db.update(interviewScoresTable).set({
              remarks: item.remarks,
              lastModifiedBy: userId,
              lastModifiedAt: now,
            }).where(eq(interviewScoresTable.id, existing[0]!.id));
          }
          continue;
        }

        const scoreVal = Math.max(0, Math.min(vivaMaxAllowed, item.score!));
        scoredSpecIds.push(item.specialityId);

        if (existing.length > 0) {
          const oldScore = existing[0]!.score;
          await db.update(interviewScoresTable).set({
            score: scoreVal,
            remarks: item.remarks !== undefined ? item.remarks : existing[0]!.remarks,
            doctorId: userId,
            submittedAt: now,
            lastModifiedBy: userId,
            lastModifiedAt: now,
          }).where(eq(interviewScoresTable.id, existing[0]!.id));

          // Log Audit Trail
          try {
            await db.execute(sql`
              INSERT INTO interview_scores_audit (candidate_id, speciality_id, doctor_id, old_score, new_score, remarks, action, changed_by_user_id)
              VALUES (${candidateId}, ${item.specialityId}, ${userId}, ${oldScore}, ${scoreVal}, ${item.remarks ?? null}, 'UPDATE', ${userId})
            `);
          } catch (_) {}
        } else {
          await db.insert(interviewScoresTable).values({
            candidateId,
            doctorId: userId,
            specialityId: item.specialityId,
            score: scoreVal,
            remarks: item.remarks ?? null,
            submittedAt: now,
            enteredBy: userId,
            enteredAt: now,
            lastModifiedBy: userId,
            lastModifiedAt: now,
          });

          // Log Audit Trail
          try {
            await db.execute(sql`
              INSERT INTO interview_scores_audit (candidate_id, speciality_id, doctor_id, old_score, new_score, remarks, action, changed_by_user_id)
              VALUES (${candidateId}, ${item.specialityId}, ${userId}, NULL, ${scoreVal}, ${item.remarks ?? null}, 'INSERT', ${userId})
            `);
          } catch (_) {}
        }

        // Mark individual speciality application as completed & active queue entries as done
        await db.update(applicationsTable)
          .set({ status: "completed" })
          .where(and(
            eq(applicationsTable.candidateId, candidateId),
            eq(applicationsTable.specialityId, item.specialityId)
          ));

        await db.execute(sql`
          UPDATE panel_queue pq
          SET status = 'done'
          FROM interview_panels ip
          WHERE pq.panel_id = ip.id
            AND pq.candidate_id = ${candidateId}
            AND ip.speciality_id = ${item.specialityId}
        `);
      }
    }

    if (updatedMindMatter && (isMindMatterPanel || !scoredSpecIds.length)) {
      await db.execute(sql`
        UPDATE panel_queue pq
        SET status = 'done'
        FROM interview_panels ip
        WHERE pq.panel_id = ip.id
          AND pq.candidate_id = ${candidateId}
          AND ip.is_mind_matter = TRUE
      `);
    }

    // 3. Selection / Interview Outcome & Unit Allocation
    const explicitDecision = status && !isDoctorRole && status !== cand.status && ["allocated", "waitlisted", "rejected", "interview_completed"].includes(status);
    if (status && !isDoctorRole) {
      const allowedStatuses = ["approved", "interview_completed", "waitlisted", "allocated", "rejected"];
      if (allowedStatuses.includes(status)) {
        const candUpdate: Record<string, any> = { status };
        if (unitId !== undefined) candUpdate.unitId = unitId;
        await db.update(candidatesTable).set(candUpdate).where(eq(candidatesTable.id, candidateId));
      }
    } else if (unitId !== undefined && !isDoctorRole) {
      await db.update(candidatesTable).set({ unitId }).where(eq(candidatesTable.id, candidateId));
    }

    // 4. Update Review Notes if specified
    if (reviewNotes !== undefined) {
      await db.update(applicationSubmissionsTable)
        .set({ reviewNotes: String(reviewNotes) })
        .where(eq(applicationSubmissionsTable.email, cand.email));
    }

    if (!explicitDecision) {
      await recalculateCandidateStatus(candidateId);
    }

    const [updatedCandidate] = await db.select().from(candidatesTable).where(eq(candidatesTable.id, candidateId));
    res.json(await fullCandidate(updatedCandidate!));
  } catch (err: any) {
    console.error("[doctor-marks-post] error:", err);
    res.status(500).json({ error: err.message || "Failed to save marks." });
  }
});

async function createCandidateDossierPdfBuffer(c: any): Promise<Buffer> {
  const full = await fullCandidate(c);
  const [sub] = await db.select().from(applicationSubmissionsTable).where(eq(applicationSubmissionsTable.email, c.email));
  const [form] = sub ? await db.select().from(applicationFormsTable).where(eq(applicationFormsTable.id, sub.formId)) : [null];
  const [program] = form ? await db.select().from(programsTable).where(eq(programsTable.id, form.programId)) : [null];
  return generateApplicationPdfBuffer({
    sub,
    form,
    program,
    candidate: c,
    includeScores: true,
    scores: {
      mcq: full.mcqScore,
      psychometric: full.psychometricScore,
      specialityTotal: full.interviewScore,
      total110: full.totalScore,
    },
  });
}

// GET /candidates/export-zip — Download ZIP package containing all candidate application dossiers organized by speciality
router.get("/candidates/export-zip", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator"), async (req, res) => {
  try {
    const candidates = await db.select().from(candidatesTable)
      .where(eq(candidatesTable.isMock, (req as any).isMockMode))
      .orderBy(desc(candidatesTable.createdAt));

    const archive = createZipArchive({ zlib: { level: 6 } });
    archive.on("warning", (warn: any) => console.warn("[candidates-export-zip] archiver warning:", warn));
    archive.on("error", (err: any) => {
      console.error("[candidates-export-zip] archiver error:", err);
      if (!res.headersSent) {
        res.status(500).json({ error: err?.message || "Archive stream error" });
      } else {
        res.end();
      }
    });
    const filename = `Candidate_Applications_By_Speciality_${Date.now()}.zip`;

    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    const finishedPromise = new Promise<void>((resolve, reject) => {
      res.on("close", resolve);
      res.on("finish", resolve);
      res.on("error", reject);
    });
    archive.pipe(res);

    const usedPaths = new Set<string>();
    for (const c of candidates) {
      try {
        const [sub] = await db.select().from(applicationSubmissionsTable).where(eq(applicationSubmissionsTable.email, c.email));
        let buffer: Buffer;
        let specs: string[] = [];

        if (sub) {
          const [form] = await db.select().from(applicationFormsTable).where(eq(applicationFormsTable.id, sub.formId));
          const [program] = form ? await db.select().from(programsTable).where(eq(programsTable.id, form.programId)) : [null];
          buffer = await generateSubmissionPdfBuffer(sub, form, program, c);
          specs = parseSpecializationString(sub.specialization);
        } else {
          buffer = await createCandidateDossierPdfBuffer(c);
          const full = await fullCandidate(c);
          if (full.preferences && full.preferences.length > 0) {
            specs = full.preferences.map((p: any) => p.specialityName).filter(Boolean);
          }
        }

        if (specs.length === 0) {
          specs = ["General_Fellowship"];
        }

        const rawFullName = c.fullName || sub?.fullName || "Candidate";
        const cleanFullName = rawFullName.trim().replace(/[^a-zA-Z0-9]/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "") || `Candidate_${c.id}`;
        const rawMobile = c.phone || sub?.phone || "NoMobile";
        const cleanMobile = rawMobile.replace(/[^a-zA-Z0-9]/g, "") || String(c.id);

        for (const spec of specs) {
          const cleanSpec = spec.trim().replace(/[^a-zA-Z0-9]/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");
          const folderName = cleanSpec || "General";
          let fileName = `${cleanFullName}_${cleanSpec || "General"}_${cleanMobile}.pdf`;
          let entryPath = `${folderName}/${fileName}`;
          if (usedPaths.has(entryPath)) {
            fileName = `${cleanFullName}_${cleanSpec || "General"}_${cleanMobile}_${c.id}.pdf`;
            entryPath = `${folderName}/${fileName}`;
          }
          usedPaths.add(entryPath);
          archive.append(buffer, { name: entryPath });
        }
      } catch (err) {
        console.error(`Failed to add PDF for candidate ${c.id}:`, err);
      }
    }

    await archive.finalize();
    await finishedPromise;
  } catch (err: any) {
    console.error("[candidates-export-zip] error:", err);
    if (!res.headersSent) res.status(500).json({ error: err.message || "Failed to generate ZIP archive." });
  }
});

// GET /candidates/bulk-dossier-pdf — Download combined single Letter-size PDF book containing all candidate dossiers
router.get("/candidates/bulk-dossier-pdf", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator"), async (req, res) => {
  try {
    const candidates = await db.select().from(candidatesTable)
      .where(eq(candidatesTable.isMock, (req as any).isMockMode))
      .orderBy(desc(candidatesTable.createdAt));

    const doc = new PDFDocument({
      margin: 36,
      size: "LETTER",
      bufferPages: true,
      autoFirstPage: false,
      info: { Title: "Cohort Application Dossier Compilation", Author: "Sankara Academy of Vision" },
    });
    const filename = `Cohort_Dossier_Compilation_${Date.now()}.pdf`;

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
    doc.pipe(res);

    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i]!;
      const full = await fullCandidate(c);
      const [sub] = await db.select().from(applicationSubmissionsTable).where(eq(applicationSubmissionsTable.email, c.email));
      const [form] = sub ? await db.select().from(applicationFormsTable).where(eq(applicationFormsTable.id, sub.formId)) : [null];
      const [program] = form ? await db.select().from(programsTable).where(eq(programsTable.id, form.programId)) : [null];

      doc.addPage({ size: "LETTER", margins: { top: 30, bottom: 34, left: 36, right: 36 } });
      await appendApplicationToPdfDoc(doc, {
        sub,
        form,
        program,
        candidate: c,
        includeScores: true,
        scores: {
          mcq: full.mcqScore,
          psychometric: full.psychometricScore,
          specialityTotal: full.interviewScore,
          total110: full.totalScore,
        },
      });
    }

    if (candidates.length === 0) {
      doc.addPage({ size: "LETTER", margins: { top: 36, bottom: 36, left: 36, right: 36 } });
      doc.font("Helvetica-Bold").fontSize(12).text("No candidate dossiers found for the current cohort.", 36, 120, { align: "center", width: 540 });
    }

    stampLetterPageFooters(doc, "CONFIDENTIAL — SANKARA ACADEMY OF VISION · COHORT APPLICATION DOSSIERS");
    doc.end();
  } catch (err: any) {
    console.error("[bulk-dossier-pdf] error:", err);
    if (!res.headersSent) res.status(500).json({ error: err.message || "Failed to generate bulk PDF compilation." });
  }
});

async function buildSpecialityAttendanceGroups(req: any): Promise<{
  programName: string;
  academicSession: string;
  groups: SpecialityAttendanceGroup[];
}> {
  const specialityIdParam = req.query["specialityId"] ? Number(req.query["specialityId"]) : null;
  const programIdParam = req.query["programId"] ? Number(req.query["programId"]) : null;
  const statusParam = String(req.query["status"] || "eligible").toLowerCase();

  const [allPrograms, allSpecs, rawCandidates] = await Promise.all([
    readDb.select().from(programsTable),
    readDb.select().from(specialitiesTable),
    readDb.select().from(candidatesTable).where(eq(candidatesTable.isMock, Boolean(req.isMockMode))),
  ]);

  const targetProgram = programIdParam
    ? allPrograms.find((p) => p.id === programIdParam)
    : allPrograms[0];

  let targetSpecs = programIdParam
    ? allSpecs.filter((s) => s.programId === programIdParam)
    : allSpecs;
  if (specialityIdParam && !isNaN(specialityIdParam)) {
    targetSpecs = targetSpecs.filter((s) => s.id === specialityIdParam);
  }
  targetSpecs = [...targetSpecs].sort((a, b) => a.name.localeCompare(b.name));

  const eligibleStatuses = new Set(["approved", "interview_completed", "allocated", "waitlisted"]);
  const filteredCandidates = rawCandidates
    .filter((c) => {
      if (statusParam === "all") return c.status !== "rejected";
      return eligibleStatuses.has(c.status);
    })
    .sort((a, b) => a.fullName.localeCompare(b.fullName));

  if (filteredCandidates.length === 0 || targetSpecs.length === 0) {
    return {
      programName: targetProgram?.name || "Fellowship Program",
      academicSession: targetProgram?.academicYear || "2026",
      groups: targetSpecs.map((sp) => ({
        specialityId: sp.id,
        specialityName: sp.name,
        specialityCode: sp.code,
        rows: [],
      })),
    };
  }

  const candIds = filteredCandidates.map((c) => c.id);
  const emails = filteredCandidates.map((c) => c.email.toLowerCase().trim()).filter(Boolean);

  const [allPrefs, allApps, allSubs, allScores, allAttempts, allExams, allBatchMarks, mmMembers, allMcqScores] = await Promise.all([
    readDb.select().from(candidatePreferencesTable).where(inArray(candidatePreferencesTable.candidateId, candIds)),
    readDb.select().from(applicationsTable).where(inArray(applicationsTable.candidateId, candIds)),
    emails.length > 0
      ? readDb.select().from(applicationSubmissionsTable).where(
          or(
            inArray(applicationSubmissionsTable.candidateId, candIds),
            inArray(sql`LOWER(email)`, emails)
          )
        )
      : readDb.select().from(applicationSubmissionsTable).where(inArray(applicationSubmissionsTable.candidateId, candIds)),
    readDb.select().from(interviewScoresTable).where(inArray(interviewScoresTable.candidateId, candIds)),
    readDb.select().from(examAttemptsTable).where(inArray(examAttemptsTable.candidateId, candIds)),
    readDb.select().from(examsTable),
    readDb.select().from(batchCandidatesTable).where(inArray(batchCandidatesTable.candidateId, candIds)),
    readDb
      .select({ doctorId: interviewPanelMembersTable.doctorId })
      .from(interviewPanelMembersTable)
      .innerJoin(interviewPanelsTable, eq(interviewPanelMembersTable.panelId, interviewPanelsTable.id))
      .where(eq(interviewPanelsTable.isMindMatter, true)),
    readDb.select().from(candidateMcqScoresTable).where(inArray(candidateMcqScoresTable.candidateId, candIds)),
  ]);

  const mcqSpecMap = new Map<string, { score: number; commonScore: number | null; specialityPartScore: number | null }>();
  for (const r of allMcqScores) {
    mcqSpecMap.set(`${r.candidateId}:${r.specialityId}`, {
      score: Number(r.score),
      commonScore: r.commonScore != null ? Number(r.commonScore) : null,
      specialityPartScore: r.specialityPartScore != null ? Number(r.specialityPartScore) : null,
    });
  }

  const mmDoctorIds = new Set(mmMembers.map((m) => m.doctorId));
  const examsMap = new Map(allExams.map((e) => [e.id, e]));
  const specsById = new Map(allSpecs.map((s) => [s.id, s]));
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

  const subByCandId = new Map<number, typeof allSubs[0]>();
  const subByEmail = new Map<string, typeof allSubs[0]>();
  for (const s of allSubs) {
    if (s.candidateId) subByCandId.set(s.candidateId, s);
    if (s.email) subByEmail.set(s.email.toLowerCase().trim(), s);
  }

  const groupMap = new Map<number, SpecialityAttendanceGroup>();
  for (const sp of targetSpecs) {
    groupMap.set(sp.id, {
      specialityId: sp.id,
      specialityName: sp.name,
      specialityCode: sp.code,
      rows: [],
    });
  }

  for (const c of filteredCandidates) {
    const sub = subByCandId.get(c.id) || (c.email ? subByEmail.get(c.email.toLowerCase().trim()) : undefined);
    const prefs = allPrefs.filter((p) => p.candidateId === c.id).sort((a, b) => a.preferenceOrder - b.preferenceOrder);
    const apps = allApps.filter((a) => a.candidateId === c.id);
    const scores = allScores
      .filter((s) => s.candidateId === c.id)
      .sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
    const attempts = allAttempts.filter((a) => a.candidateId === c.id);
    const batches = allBatchMarks.filter((b) => b.candidateId === c.id);

    const isMM = (s: { specialityId: number | null; doctorId: number }) =>
      s.specialityId === null || mmDoctorIds.has(s.doctorId);

    const mmScores = scores.filter(isMM);
    const vivaScores = scores.filter((s) => !isMM(s) && s.specialityId !== null);

    const mcqAttempts = attempts.filter((a) => examsMap.get(a.examId)?.kind === "mcq" && a.score != null);
    const psychoAttempts = attempts.filter((a) => examsMap.get(a.examId)?.kind?.startsWith("psychometric") && a.score != null);
    const batchMcq = batches.find((b) => b.mcqScore != null)?.mcqScore ?? null;
    const batchPsycho = batches.find((b) => b.psychometricScore != null)?.psychometricScore ?? null;

    const mcqScore = c.mcqScore != null && c.mcqScore !== ""
      ? parseFloat(c.mcqScore)
      : mcqAttempts.length > 0
        ? mcqAttempts.reduce((acc, a) => acc + (a.score ?? 0), 0) / mcqAttempts.length
        : batchMcq;

    const psychometricScore = mmScores.length > 0
      ? mmScores[0]!.score
      : c.psychometricScore != null && c.psychometricScore !== ""
        ? parseFloat(c.psychometricScore)
        : psychoAttempts.length > 0
          ? psychoAttempts.reduce((acc, a) => acc + (a.score ?? 0), 0) / psychoAttempts.length
          : batchPsycho;

    // Collect all specialities this candidate belongs to (apps + prefs + submission fallback)
    const specOrderMap = new Map<number, number | null>();
    prefs.forEach((p) => {
      if (!specOrderMap.has(p.specialityId)) specOrderMap.set(p.specialityId, p.preferenceOrder);
    });
    apps.forEach((a) => {
      if (!specOrderMap.has(a.specialityId)) specOrderMap.set(a.specialityId, null);
    });
    if (specOrderMap.size === 0 && sub?.specialization) {
      parseSpecializationString(sub.specialization).forEach((spName, idx) => {
        const matched = allSpecs.find(
          (sp) => norm(sp.name) === norm(spName) || norm(sp.code) === norm(spName)
        );
        if (matched && !specOrderMap.has(matched.id)) {
          specOrderMap.set(matched.id, idx + 1);
        }
      });
    }

    const allSpecialities = [...specOrderMap.keys()]
      .map((id) => specsById.get(id)?.name)
      .filter((n): n is string => Boolean(n));

    const qualStr = [sub?.pgQualifications || c.qualification, sub?.degree].filter(Boolean).join(" · ");

    for (const [specId, prefOrder] of specOrderMap.entries()) {
      const grp = groupMap.get(specId);
      if (!grp) continue;
      const app = apps.find((a) => a.specialityId === specId);
      const specViva = vivaScores.find((v) => v.specialityId === specId);
      const specMcq = mcqSpecMap.get(`${c.id}:${specId}`);
      grp.rows.push({
        candidateId: c.id,
        candidateCode: c.candidateCode,
        hallTicketNumber: app?.hallTicketNumber ?? null,
        fullName: c.fullName,
        email: c.email,
        phone: c.phone,
        qualification: qualStr || null,
        college: sub?.medicalCollege || c.collegeName || null,
        preferenceOrder: prefOrder,
        allSpecialities: allSpecialities.length > 0 ? allSpecialities : [grp.specialityName],
        mcqScore: specMcq !== undefined ? specMcq.score : mcqScore,
        mcqCommonScore: specMcq?.commonScore ?? null,
        mcqSpecPartScore: specMcq?.specialityPartScore ?? null,
        psychometricScore,
        vivaScore: specViva ? specViva.score : null,
        status: app?.status || c.status,
      });
    }
  }

  return {
    programName: targetProgram?.name || "Fellowship Selection",
    academicSession: targetProgram?.academicYear || "2026",
    groups: [...groupMap.values()],
  };
}

router.get(
  "/candidates/attendance-sheet-pdf",
  requireAuth,
  requireRole("super_admin", "program_admin", "central_exam_coordinator", "exam_coordinator", "unit_coordinator"),
  async (req, res) => {
    try {
      const { programName, academicSession, groups } = await buildSpecialityAttendanceGroups(req);
      const pdfBuffer = await generateAttendanceSheetPdf({ programName, academicSession, groups });
      const specIdParam = req.query["specialityId"];
      const singleName = specIdParam && groups.length === 1 ? `_${groups[0]!.specialityCode}` : "_All_Specialities";
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="Final_Attendance_Sheet${singleName}.pdf"`);
      res.send(pdfBuffer);
    } catch (err: any) {
      console.error("[attendance-sheet-pdf] Error:", err);
      res.status(500).json({ error: err.message || "Failed to generate attendance sheet PDF" });
    }
  }
);

router.get(
  "/candidates/attendance-sheet-excel",
  requireAuth,
  requireRole("super_admin", "program_admin", "central_exam_coordinator", "exam_coordinator", "unit_coordinator"),
  async (req, res) => {
    try {
      const { groups } = await buildSpecialityAttendanceGroups(req);
      const buffer = generateAttendanceSheetExcel({ groups });
      const specIdParam = req.query["specialityId"];
      const singleName = specIdParam && groups.length === 1 ? `_${groups[0]!.specialityCode}` : "_All_Specialities";
      res.setHeader("Content-Disposition", `attachment; filename="Final_Attendance_Sheet${singleName}.xlsx"`);
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.send(buffer);
    } catch (err: any) {
      console.error("[attendance-sheet-excel] Error:", err);
      res.status(500).json({ error: err.message || "Failed to generate attendance sheet Excel" });
    }
  }
);

router.get("/candidates/:candidateId", requireAuth, async (req, res, next) => {
  const id = Number(req.params["candidateId"]);
  if (isNaN(id)) return next();
  const [c] = await db.select().from(candidatesTable).where(eq(candidatesTable.id, id));
  if (!c) { res.status(404).json({ error: "Not found" }); return; }
  res.json(await fullCandidate(c));
});

// POST /candidates/:candidateId/documents — Attach / update a document for a candidate
router.post(
  "/candidates/:candidateId/documents",
  requireAuth,
  requireRole("super_admin", "program_admin", "central_exam_coordinator", "exam_coordinator", "doctor"),
  async (req, res) => {
    try {
      const candidateId = Number(req.params["candidateId"]);
      const { docType, fileName, fileUrl } = req.body as { docType: string; fileName?: string; fileUrl: string };
      if (!docType || !fileUrl) {
        return res.status(400).json({ error: "docType and fileUrl are required" });
      }

      const existing = await db.select().from(documentsTable).where(
        and(eq(documentsTable.candidateId, candidateId), eq(documentsTable.docType, docType))
      );

      let doc;
      if (existing.length > 0) {
        [doc] = await db.update(documentsTable).set({
          fileUrl,
          fileName: fileName || `${docType}.pdf`,
          uploadedAt: new Date(),
        }).where(eq(documentsTable.id, existing[0]!.id)).returning();
      } else {
        [doc] = await db.insert(documentsTable).values({
          candidateId,
          docType,
          fileName: fileName || `${docType}.pdf`,
          fileUrl,
          uploadedAt: new Date(),
        }).returning();
      }

      // Also sync to application_submissions if LOR1/LOR2/PHOTO
      if (docType === "LOR1" || docType === "LOR2" || docType === "PHOTO") {
        const field = docType === "LOR1" ? "lor1Url" : (docType === "LOR2" ? "lor2Url" : "photoUrl");
        await db.update(applicationSubmissionsTable)
          .set({ [field]: fileUrl })
          .where(eq(applicationSubmissionsTable.candidateId, candidateId));
      }

      res.status(201).json(doc);
    } catch (err: any) {
      console.error("[candidate-document-attach] error:", err);
      res.status(500).json({ error: err.message || "Failed to attach document" });
    }
  }
);

router.post("/candidates/:candidateId/assign-unit", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator"), async (req, res) => {
  const id = Number(req.params["candidateId"]);
  const { unitId } = req.body as { unitId: number };
  const [c] = await db.update(candidatesTable).set({ unitId }).where(eq(candidatesTable.id, id)).returning();
  if (!c) { res.status(404).json({ error: "Not found" }); return; }
  const units = await db.select().from(unitsTable);
  const unit = c.unitId ? units.find((u) => u.id === c.unitId) : null;
  res.json({
    id: c.id,
    candidateCode: c.candidateCode,
    fullName: c.fullName,
    email: c.email,
    phone: c.phone,
    unitId: c.unitId,
    unitName: unit?.name ?? null,
    unitCmoName: unit ? resolveUnitCmoName(unit.name, unit.cmoName) : null,
    status: c.status,
    mcqScore: null,
    psychometricScore: null,
    interviewScore: null,
    totalScore: null,
    rank: null,
    createdAt: c.createdAt.toISOString(),
  });
});

// Helper: cascade-delete all related records for a set of candidate IDs
async function cascadeDeleteCandidates(ids: number[]) {
  const { inArray, sql } = await import("drizzle-orm");
  if (!ids || ids.length === 0) return;
  
  await db.delete(interviewScoresTable).where(inArray(interviewScoresTable.candidateId, ids)).catch(() => {});
  await db.delete(doctorAssignmentsTable).where(inArray(doctorAssignmentsTable.candidateId, ids)).catch(() => {});
  await db.delete(documentsTable).where(inArray(documentsTable.candidateId, ids)).catch(() => {});
  await db.delete(candidateExamAssignmentsTable).where(inArray(candidateExamAssignmentsTable.candidateId, ids)).catch(() => {});
  await db.delete(examAttemptsTable).where(inArray(examAttemptsTable.candidateId, ids)).catch(() => {});
  await db.delete(candidatePreferencesTable).where(inArray(candidatePreferencesTable.candidateId, ids)).catch(() => {});
  await db.delete(applicationsTable).where(inArray(applicationsTable.candidateId, ids)).catch(() => {});
  await db.delete(batchCandidatesTable).where(inArray(batchCandidatesTable.candidateId, ids)).catch(() => {});
  
  // Clean up any panel queue rows and scoring entries
  await db.execute(sql`DELETE FROM panel_queue WHERE candidate_id = ANY(${ids})`).catch(() => {});
  await db.execute(sql`DELETE FROM interview_panel_member_scores WHERE candidate_id = ANY(${ids})`).catch(() => {});
  await db.execute(sql`DELETE FROM interview_panel_member_scoring_audit WHERE candidate_id = ANY(${ids})`).catch(() => {});
  
  await db.delete(candidatesTable).where(inArray(candidatesTable.id, ids));
}

// DELETE single candidate
router.delete("/candidates/:id", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator"), async (req, res) => {
  const id = Number(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  await cascadeDeleteCandidates([id]);
  res.json({ success: true });
});

// POST bulk-delete candidates
router.post("/candidates/bulk-delete", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator", "exam_coordinator"), async (req, res) => {
  const { ids } = req.body as { ids: number[] };
  if (!Array.isArray(ids) || ids.length === 0) { res.status(400).json({ error: "ids array required" }); return; }
  await cascadeDeleteCandidates(ids);
  res.json({ success: true, deleted: ids.length });
});

// POST bulk-status update candidates
router.post("/candidates/bulk-status", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator", "exam_coordinator"), async (req, res) => {
  const { ids, status } = req.body as { ids: number[]; status: string };
  if (!Array.isArray(ids) || ids.length === 0 || !status) {
    res.status(400).json({ error: "ids array and status string required" });
    return;
  }
  await db.update(candidatesTable)
    .set({ status: status as any })
    .where(inArray(candidatesTable.id, ids));
  
  // Also update linked applications status if applicable
  await db.update(applicationsTable)
    .set({ status: status as any })
    .where(inArray(applicationsTable.candidateId, ids));

  res.json({ success: true, updated: ids.length, status });
});

// POST bulk-assign-batch candidates
router.post("/candidates/bulk-assign-batch", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator", "exam_coordinator"), async (req, res) => {
  const { candidateIds, batchId } = req.body as { candidateIds: number[]; batchId: number };
  if (!Array.isArray(candidateIds) || candidateIds.length === 0 || !batchId) {
    res.status(400).json({ error: "candidateIds array and batchId required" });
    return;
  }
  // Update applications
  await db.update(applicationsTable)
    .set({ batchId })
    .where(inArray(applicationsTable.candidateId, candidateIds));

  // Upsert batch_candidates
  for (const cid of candidateIds) {
    await db.insert(batchCandidatesTable)
      .values({ batchId, candidateId: cid })
      .onConflictDoNothing();
  }

  res.json({ success: true, assigned: candidateIds.length, batchId });
});


// Send formal offer letter email
router.post("/candidates/:id/send-offer", requireAuth, requireRole("super_admin", "program_admin"), async (req, res) => {
  const id = Number(req.params.id);
  const [c] = await db.select().from(candidatesTable).where(eq(candidatesTable.id, id));
  if (!c) { res.status(404).json({ error: "Candidate not found" }); return; }

  // Must be allocated
  if (c.status !== "allocated") {
    res.status(400).json({ error: "Candidate must be allocated before sending an offer letter" });
    return;
  }

  const [sub] = await db.select().from(applicationSubmissionsTable).where(eq(applicationSubmissionsTable.email, c.email));
  const reviewNotes = sub?.reviewNotes || "";
  
  let specialization = "Fellowship";
  if (reviewNotes.startsWith("Allocated to ")) {
    specialization = reviewNotes.replace("Allocated to ", "");
  }

  const units = await db.select().from(unitsTable);
  const unit = c.unitId ? units.find(u => u.id === c.unitId) : null;
  const unitName = unit?.name || "Sankara Eye Hospital";

  try {
    const [settings] = await db.select().from(emailSettingsTable).limit(1);
    
    // 1. Get Template ID (priority: passed ID > program ID > global ID)
    let templateId = req.body.templateId; // Use the specific template selected in UI
    
    if (!templateId) {
      // Fallback logic
      templateId = settings?.googleDocsTemplateId;
      const [submission] = await db.select().from(applicationSubmissionsTable).where(eq(applicationSubmissionsTable.email, c.email));
      if (submission?.formId) {
        const [form] = await db.select().from(applicationFormsTable).where(eq(applicationFormsTable.id, submission.formId));
        if (form?.programId) {
          const [prog] = await db.select().from(programsTable).where(eq(programsTable.id, form.programId));
          const progAny = prog as any;
          if (progAny?.offerLetterTemplateId) {
            templateId = String(progAny.offerLetterTemplateId);
          }
        }
      }
    } else {
      // Fetch the actual google doc ID from our templates table
      const [tpl] = await db.select().from(documentTemplatesTable).where(eq(documentTemplatesTable.id, Number(templateId)));
      if (tpl) templateId = tpl.googleDocId;
    }

    if (templateId && settings?.googleServiceAccountJson) {
      // Build replacements
      const replacements: Record<string, string> = {
        letter_date: new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' }),
        name: c.fullName,
        address: c.address || "",
        interview_date: req.body.interview_date || "—",
        specialization: specialization,
        unit: unitName,
        duration: req.body.duration || "24 Months",
        start_date: req.body.start_date || "—",
        reporting_date: req.body.reporting_date || "—",
        induction_dates: req.body.induction_dates || "—",
        stipend: String(req.body.stipend || "0"),
        stipend_words: req.body.stipend_words || "Zero",
        reporting_doctor: req.body.reporting_doctor || "the Chief Medical Officer",
        signing_authority: req.body.signing_authority || "Director",
        ...(req.body.custom_fields || {})
      };

      const pdfBuffer = await processGoogleDocTemplate({
        templateId,
        serviceAccountJson: settings.googleServiceAccountJson,
        replacements
      });

      await sendOfferLetterWithAttachment({
        toEmail: c.email,
        toName: c.fullName,
        pdfBuffer,
        fileName: `Offer_Letter_${c.candidateCode}.pdf`
      });
    } else {
      // Fallback to HTML template
      await sendOfferLetterEmail({
        toEmail: c.email,
        toName: c.fullName,
        candidateCode: c.candidateCode,
        specialization,
        unitName
      });
    }
    
    // Mark as sent
    const newNotes = reviewNotes + " [OFFER SENT]";
    await db.update(applicationSubmissionsTable)
      .set({ reviewNotes: newNotes })
      .where(eq(applicationSubmissionsTable.email, c.email));

    res.json({ success: true, method: settings?.googleDocsTemplateId ? "google_docs" : "html" });
  } catch (e: any) {
    console.error("[email] Failed to send offer letter", e);
    res.status(500).json({ error: e.message || "Failed to send email." });
  }
});

// Generate and Download PDF
router.post("/candidates/:id/generate-document", requireAuth, requireRole("super_admin", "program_admin"), async (req, res) => {
  const id = Number(req.params.id);
  const [c] = await db.select().from(candidatesTable).where(eq(candidatesTable.id, id));
  if (!c) { res.status(404).json({ error: "Candidate not found" }); return; }

  const [subForNotes] = await db.select().from(applicationSubmissionsTable).where(eq(applicationSubmissionsTable.email, c.email));
  const cReviewNotes = subForNotes?.reviewNotes ?? "";
  const specialization = cReviewNotes.includes("Allocated to ") 
    ? cReviewNotes.replace("Allocated to ", "").split(" [")[0] 
    : "Fellowship";

  const units = await db.select().from(unitsTable);
  const unit = c.unitId ? units.find(u => u.id === c.unitId) : null;
  const unitName = unit?.name || "Sankara Eye Hospital";

  try {
    const [settings] = await db.select().from(emailSettingsTable).limit(1);
    let googleDocId = req.body.templateId; 

    if (googleDocId && !isNaN(Number(googleDocId))) {
       const [tpl] = await db.select().from(documentTemplatesTable).where(eq(documentTemplatesTable.id, Number(googleDocId)));
       if (tpl) googleDocId = tpl.googleDocId;
    }

    if (!googleDocId) googleDocId = settings?.googleDocsTemplateId;

    if (!googleDocId || !settings?.googleServiceAccountJson) {
      return res.status(400).json({ error: "No document template configured." });
    }

    const replacements: Record<string, string> = {
      letter_date: new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' }),
      name: c.fullName,
      address: c.address || "",
      interview_date: req.body.interview_date || "—",
      specialization: specialization,
      unit: unitName,
      duration: req.body.duration || "24 Months",
      start_date: req.body.start_date || "—",
      reporting_date: req.body.reporting_date || "—",
      induction_dates: req.body.induction_dates || "—",
      stipend: String(req.body.stipend || "0"),
      stipend_words: req.body.stipend_words || "Zero",
      reporting_doctor: req.body.reporting_doctor || "the Chief Medical Officer",
      signing_authority: req.body.signing_authority || "Director",
      ...(req.body.custom_fields || {})
    };

    const pdfBuffer = await processGoogleDocTemplate({
      templateId: googleDocId,
      serviceAccountJson: settings.googleServiceAccountJson,
      replacements
    });

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename=Offer_${c.candidateCode}.pdf`);
    res.send(pdfBuffer);
  } catch (e: any) {
    console.error("[doc-gen] failed", e);
    res.status(500).json({ error: e.message || "Failed to generate document." });
  }
});

// GET /candidates/:id/call-letter-pdf (Auto-detects Retina vs Anterior, supports id=0 on-demand)
router.get("/candidates/:id/call-letter-pdf", requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    let c: any = null;
    let sub: any = null;
    if (id > 0) {
      const [found] = await db.select().from(candidatesTable).where(eq(candidatesTable.id, id));
      c = found;
      if (c) {
        const [foundSub] = await db.select().from(applicationSubmissionsTable).where(eq(applicationSubmissionsTable.email, c.email));
        sub = foundSub;
      }
    }

    const candidateName = (req.query.candidateName as string) || c?.fullName || "Dr. Candidate";
    const candidateCode = (req.query.candidateCode as string) || c?.candidateCode || "SAV-2027-001";
    let spec = (req.query.specialization as string) || "";
    if (!spec && sub?.specialization) {
      try {
        const parsed = typeof sub.specialization === "string" && sub.specialization.startsWith("[")
          ? JSON.parse(sub.specialization)
          : [sub.specialization];
        spec = Array.isArray(parsed) ? parsed.join(", ") : String(sub.specialization);
      } catch (e) {
        spec = String(sub.specialization);
      }
    }
    if (!spec) spec = "Vitreo Retina";

    const pdfBuffer = await generateCallLetterPdf({
      candidateName,
      candidateCode,
      specialization: spec,
      email: (req.query.email as string) || c?.email || "candidate@sankaraeye.com",
      phone: (req.query.phone as string) || c?.phone || "",
      address: (req.query.address as string) || c?.address || "",
      applicationId: sub?.id || (c?.id || 1),
      interviewDate: (req.query.interviewDate as string) || (isRetinaSpecialty(spec) ? "07.12.2026, Monday" : "08.12.2026, Tuesday"),
      reportingTime: (req.query.reportingTime as string) || "8:00 AM Sharp",
      venue: (req.query.venue as string) || "Sankara Eye Hospital, Varthur Main Road, Kundalahalli Gate, Bengaluru – 560037",
    });

    const isRetina = isRetinaSpecialty(spec);
    const filename = `Interview_Call_Letter_${isRetina ? "Retina" : "Anterior"}_${candidateCode}.pdf`;

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
    res.send(pdfBuffer);
  } catch (err: any) {
    console.error("[call-letter-pdf] Error:", err);
    res.status(500).json({ error: err.message || "Failed to generate call letter" });
  }
});

async function resolveCandidateOfferContext(
  id: number,
  params: Record<string, any>
) {
  let c: typeof candidatesTable.$inferSelect | null = null;
  let sub: typeof applicationSubmissionsTable.$inferSelect | null = null;

  if (id > 0) {
    const [found] = await db.select().from(candidatesTable).where(eq(candidatesTable.id, id));
    c = found ?? null;
    if (c) {
      const [foundSub] = await db
        .select()
        .from(applicationSubmissionsTable)
        .where(
          or(
            eq(applicationSubmissionsTable.candidateId, c.id),
            eq(applicationSubmissionsTable.email, c.email)
          )
        );
      sub = foundSub ?? null;
    }
  }

  const units = await db.select().from(unitsTable);
  const paramUnitId = params.unitId ? Number(params.unitId) : null;
  const paramUnitName = typeof params.unitName === "string" ? params.unitName.trim() : "";

  let matchedUnit = paramUnitId ? units.find((u) => u.id === paramUnitId) : undefined;
  if (!matchedUnit && paramUnitName) {
    const cleanParamUnit = paramUnitName
      .replace(/^sankara\s+eye\s+hospital\s*[-–—,:]?\s*/i, "")
      .trim()
      .toLowerCase();
    matchedUnit = units.find(
      (u) =>
        u.name.toLowerCase() === cleanParamUnit ||
        u.name.toLowerCase() === paramUnitName.toLowerCase() ||
        u.name.toLowerCase().includes(cleanParamUnit) ||
        cleanParamUnit.includes(u.name.toLowerCase())
    );
  }
  if (!matchedUnit && c?.unitId) {
    matchedUnit = units.find((u) => u.id === c!.unitId);
  }

  const unitName = paramUnitName
    ? (matchedUnit?.name || paramUnitName)
    : (matchedUnit?.name || "Bangalore");

  const resolvedCmoRaw = resolveUnitCmoName(
    unitName,
    typeof params.cmoName === "string" && params.cmoName.trim() ? params.cmoName.trim() : matchedUnit?.cmoName
  );
  const reportingAuthority = formatReportingAuthority(resolvedCmoRaw, unitName);

  const cReviewNotes = sub?.reviewNotes ?? "";
  let specialization = typeof params.specialization === "string" ? params.specialization.trim() : "";
  if (!specialization && cReviewNotes.includes("Allocated to ")) {
    specialization = cReviewNotes.replace("Allocated to ", "").split(" [")[0].trim();
  }
  if (!specialization && c) {
    const prefs = await db
      .select()
      .from(candidatePreferencesTable)
      .where(eq(candidatePreferencesTable.candidateId, c.id));
    if (prefs.length > 0) {
      prefs.sort((a, b) => a.preferenceOrder - b.preferenceOrder);
      const [topSpec] = await db
        .select()
        .from(specialitiesTable)
        .where(eq(specialitiesTable.id, prefs[0]!.specialityId));
      if (topSpec?.name) specialization = topSpec.name;
    }
  }
  if (!specialization && sub?.specialization) {
    specialization = parseSpecializationString(sub.specialization)[0] || "";
  }
  if (!specialization) specialization = "Vitreo Retina";

  const stipendInput = params.stipend;
  let stipendNum = 40000;
  let stipendFormatted = "Rs 40,000";
  if (stipendInput !== undefined && stipendInput !== null && String(stipendInput).trim() !== "") {
    const parsed = typeof stipendInput === "number"
      ? stipendInput
      : Number(String(stipendInput).replace(/[^0-9]/g, ""));
    if (/\d/.test(String(stipendInput)) && parsed >= 0) {
      stipendNum = parsed;
      stipendFormatted = `Rs ${parsed.toLocaleString("en-IN")}`;
    } else {
      stipendFormatted = String(stipendInput).trim();
    }
  }

  const rawDur = params.duration ? Number(String(params.duration).replace(/[^0-9]/g, "")) : 0;
  const duration = rawDur > 0 ? rawDur : getDefaultFellowshipDurationMonths(specialization);
  const effectiveDate = (params.effectiveDate || params.start_date || "11.01.2027, Monday") as string;
  const interviewDate = (
    params.interviewDate ||
    params.interview_date ||
    (isRetinaSpecialty(specialization) ? "07.12.2026, Monday" : "08.12.2026, Tuesday")
  ) as string;
  const inductionDate = (params.inductionDate || "07.01.2027 & 08.01.2027 (Thursday & Friday) at Bengaluru") as string;
  const candidateName = (params.candidateName as string) || c?.fullName || "Tejaswini";
  const candidateCode = (params.candidateCode as string) || c?.candidateCode || "SAV-2027-001";
  const address = (params.address as string) || c?.address || sub?.permanentAddress || sub?.mailingAddress || "Sankara Eye Hospital Campus";

  return {
    c,
    sub,
    matchedUnit,
    unitName,
    cmoName: reportingAuthority,
    specialization,
    stipendNum,
    stipendFormatted,
    duration,
    effectiveDate,
    interviewDate,
    inductionDate,
    candidateName,
    candidateCode,
    address,
  };
}

// GET /candidates/:id/offer-letter-pdf (Official Standard Format, supports id=0 on-demand & ?blank=1 template)
router.get("/candidates/:id/offer-letter-pdf", requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const isBlank = req.query.blank === "1" || req.query.blank === "true";

    if (isBlank) {
      const pdfBuffer = await generateOfferLetterPdf({
        candidateName: "",
        candidateCode: "",
        specialization: "",
        unitName: "",
        isBlankTemplate: true,
      });
      const disposition = req.query.download === "1" ? "attachment" : "inline";
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `${disposition}; filename="Fellowship_Offer_Letter_Blank_Template.pdf"`);
      return res.send(pdfBuffer);
    }

    const ctx = await resolveCandidateOfferContext(id, req.query as Record<string, any>);

    const pdfBuffer = await generateOfferLetterPdf({
      candidateName: ctx.candidateName,
      candidateCode: ctx.candidateCode,
      specialization: ctx.specialization,
      unitName: ctx.unitName,
      cmoName: ctx.cmoName,
      address: ctx.address,
      durationMonths: ctx.duration,
      effectiveDate: ctx.effectiveDate,
      stipendAmount: ctx.stipendFormatted,
      interviewDate: ctx.interviewDate,
      inductionDate: ctx.inductionDate,
    });

    const filename = `Fellowship_Offer_Letter_${ctx.candidateCode}.pdf`;
    const disposition = req.query.download === "1" ? "attachment" : "inline";
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `${disposition}; filename="${filename}"`);
    res.send(pdfBuffer);
  } catch (err: any) {
    console.error("[offer-letter-pdf] Error:", err);
    res.status(500).json({ error: err.message || "Failed to generate offer letter" });
  }
});

// POST /candidates/:id/send-call-letter (Emails Call Letter with PDF)
router.post("/candidates/:id/send-call-letter", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator"), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const [c] = await db.select().from(candidatesTable).where(eq(candidatesTable.id, id));
    if (!c) { res.status(404).json({ error: "Candidate not found" }); return; }

    const [sub] = await db.select().from(applicationSubmissionsTable).where(eq(applicationSubmissionsTable.email, c.email));
    let spec = (req.body.specialization as string) || "";
    if (!spec && sub?.specialization) {
      try {
        const parsed = typeof sub.specialization === "string" && sub.specialization.startsWith("[")
          ? JSON.parse(sub.specialization)
          : [sub.specialization];
        spec = Array.isArray(parsed) ? parsed.join(", ") : String(sub.specialization);
      } catch (e) {
        spec = String(sub.specialization);
      }
    }
    if (!spec) spec = "Ophthalmology Fellowship";

    const pdfBuffer = await generateCallLetterPdf({
      candidateName: req.body.candidateName || c.fullName,
      candidateCode: c.candidateCode,
      specialization: spec,
      email: c.email,
      phone: c.phone,
      address: req.body.address || c.address,
      applicationId: sub?.id || c.id,
      interviewDate: req.body.interviewDate,
      reportingTime: req.body.reportingTime,
      venue: req.body.venue,
    });

    const isRetina = isRetinaSpecialty(spec);
    const fileName = `Interview_Call_Letter_${isRetina ? "Retina" : "Anterior"}_${c.candidateCode}.pdf`;

    const emailResult = await sendCallLetterWithAttachment({
      toEmail: c.email,
      toName: c.fullName,
      pdfBuffer,
      fileName,
      interviewDate: req.body.interviewDate,
      reportingTime: req.body.reportingTime,
      venue: req.body.venue,
      specialization: spec,
    });

    res.json({
      success: true,
      isRetina,
      fileName,
      emailSent: emailResult.sent,
      message: emailResult.sent
        ? "Call letter dispatched by email and ready for download."
        : "Call letter PDF generated successfully. (Note: Email was not sent because SMTP is not configured. Download PDF directly).",
    });
  } catch (err: any) {
    console.error("[send-call-letter] Error:", err);
    res.status(500).json({ error: err.message || "Failed to generate call letter" });
  }
});

// POST /candidates/:id/send-offer-letter (Emails Offer Letter with PDF)
router.post("/candidates/:id/send-offer-letter", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator"), async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!id || isNaN(id)) {
      res.status(400).json({ error: "A registered candidate must be selected to dispatch an offer letter email." });
      return;
    }

    const ctx = await resolveCandidateOfferContext(id, (req.body || {}) as Record<string, any>);
    if (!ctx.c) { res.status(404).json({ error: "Candidate not found" }); return; }
    if (!ctx.c.email) { res.status(400).json({ error: "Candidate does not have an email address on record." }); return; }

    // Persist unit allocation & specialization note if matched unit changed or submitted
    if (ctx.matchedUnit && ctx.matchedUnit.id !== ctx.c.unitId && req.body?.persistAllocation !== false) {
      await db.update(candidatesTable).set({ unitId: ctx.matchedUnit.id }).where(eq(candidatesTable.id, ctx.c.id));
    }

    const pdfBuffer = await generateOfferLetterPdf({
      candidateName: ctx.candidateName,
      candidateCode: ctx.candidateCode,
      specialization: ctx.specialization,
      unitName: ctx.unitName,
      cmoName: ctx.cmoName,
      address: ctx.address,
      durationMonths: ctx.duration,
      effectiveDate: ctx.effectiveDate,
      stipendAmount: ctx.stipendFormatted,
      interviewDate: ctx.interviewDate,
      inductionDate: ctx.inductionDate,
    });

    const fileName = `Fellowship_Offer_Letter_${ctx.candidateCode}.pdf`;

    const emailResult = await sendOfferLetterWithAttachment({
      toEmail: ctx.c.email,
      toName: ctx.candidateName,
      pdfBuffer,
      fileName,
      specialization: ctx.specialization,
      unitName: ctx.unitName,
      cmoName: ctx.cmoName,
      stipendFormatted: ctx.stipendFormatted,
      durationMonths: ctx.duration,
      effectiveDate: ctx.effectiveDate,
    });

    if (emailResult.sent && ctx.sub) {
      const existingNotes = ctx.sub.reviewNotes || "";
      const nextNotes = existingNotes.includes("[OFFER SENT]")
        ? existingNotes
        : `${existingNotes ? `${existingNotes} ` : ""}[OFFER SENT]`.trim();
      await db
        .update(applicationSubmissionsTable)
        .set({ reviewNotes: nextNotes })
        .where(eq(applicationSubmissionsTable.id, ctx.sub.id));
    }

    res.json({
      success: true,
      fileName,
      unitName: ctx.unitName,
      cmoName: ctx.cmoName,
      specialization: ctx.specialization,
      stipend: ctx.stipendFormatted,
      emailSent: emailResult.sent,
      message: emailResult.sent
        ? `Offer letter emailed to ${ctx.c.email} (${ctx.specialization} · ${ctx.unitName} · ${ctx.cmoName}).`
        : (emailResult.reason || "Offer letter PDF generated, but email could not be sent. Verify SMTP Email Settings."),
    });
  } catch (err: any) {
    console.error("[send-offer-letter] Error:", err);
    res.status(500).json({ error: err.message || "Failed to generate offer letter" });
  }
});

// GET /candidates/:id/summary-pdf & /candidates/:id/application-pdf — Full Application Dossier PDF (US Letter + Dual Logos)
router.get(["/candidates/:id/summary-pdf", "/candidates/:id/application-pdf", "/candidates/:id/pdf"], requireAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const [c] = await db.select().from(candidatesTable).where(eq(candidatesTable.id, id));
    if (!c) { res.status(404).json({ error: "Candidate not found" }); return; }

    const full = await fullCandidate(c);
    const [sub] = await db.select().from(applicationSubmissionsTable).where(eq(applicationSubmissionsTable.email, c.email));
    const [form] = sub ? await db.select().from(applicationFormsTable).where(eq(applicationFormsTable.id, sub.formId)) : [null];
    const [program] = form ? await db.select().from(programsTable).where(eq(programsTable.id, form.programId)) : [null];

    const firstSpecName = full.appliedSpecialities?.[0]?.specialityName ?? null;
    const summaryRubric = getSpecialityRubric(firstSpecName);
    const pdfBuffer = await generateApplicationPdfBuffer({
      sub,
      form,
      program,
      candidate: c,
      includeScores: true,
      scores: {
        mcq: full.mcqScore,
        psychometric: full.psychometricScore,
        specialityTotal: full.interviewScore,
        total110: full.totalScore,
        mcqMax: summaryRubric.mcqMax,
        vivaMax: summaryRubric.vivaMax,
      },
    });

    const cleanName = (c.fullName || "Candidate").replace(/[^a-zA-Z0-9_-]/g, "_");
    const filename = `Application_${cleanName}_${c.candidateCode || id}.pdf`;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
    res.send(pdfBuffer);
  } catch (e: any) {
    console.error("[summary-pdf] failed", e);
    if (!res.headersSent) res.status(500).json({ error: e.message || "Failed to generate summary PDF." });
  }
});

// POST /candidates/:id/batches — Assign specific applications to batches directly
router.post("/candidates/:id/batches", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator"), async (req, res) => {
  const candidateId = Number(req.params.id);
  const { schedules } = req.body as { schedules: { applicationId: number; batchId: number | null }[] };
  
  try {
    for (const s of schedules) {
      let appId = s.applicationId;
      if (appId <= 0) {
        const specId = Math.abs(appId);
        const [existingApp] = await db.select().from(applicationsTable).where(
          and(eq(applicationsTable.candidateId, candidateId), eq(applicationsTable.specialityId, specId))
        );
        if (existingApp) {
          appId = existingApp.id;
        } else {
          const sp = (await db.select().from(specialitiesTable).where(eq(specialitiesTable.id, specId)))[0];
          const prefix = sp?.code ? sp.code.toUpperCase() : "GEN";
          const countResult = await db.execute(sql`
            SELECT COUNT(*)::int as count FROM applications WHERE speciality_id = ${specId} AND hall_ticket_number IS NOT NULL
          `);
          const seq = Number(countResult.rows[0]?.count ?? 0) + 1;
          const hallTicketNumber = `${prefix}-2026-${String(seq).padStart(3, "0")}`;
          const [newApp] = await db.insert(applicationsTable).values({
            candidateId,
            specialityId: specId,
            hallTicketNumber,
            status: "approved",
          }).returning();
          if (newApp) appId = newApp.id;
        }
      }

      if (s.batchId) {
        // 1. Update applicationsTable
        await db.update(applicationsTable)
          .set({ batchId: s.batchId, status: "scheduled" })
          .where(and(eq(applicationsTable.id, appId), eq(applicationsTable.candidateId, candidateId)));
          
        // 2. Insert or update in batchCandidatesTable
        const existing = await db.select().from(batchCandidatesTable).where(
          and(
            eq(batchCandidatesTable.batchId, s.batchId),
            eq(batchCandidatesTable.candidateId, candidateId)
          )
        );
        if (existing.length === 0) {
          await db.insert(batchCandidatesTable).values({
            batchId: s.batchId,
            candidateId,
            status: "assigned"
          });
        }
      } else {
        // Remove batchId
        const [appRow] = await db.select().from(applicationsTable).where(eq(applicationsTable.id, appId));
        if (appRow && appRow.batchId) {
          await db.delete(batchCandidatesTable).where(
            and(
              eq(batchCandidatesTable.batchId, appRow.batchId),
              eq(batchCandidatesTable.candidateId, candidateId)
            )
          );
        }
        await db.update(applicationsTable)
          .set({ batchId: null, status: "approved" })
          .where(and(eq(applicationsTable.id, appId), eq(applicationsTable.candidateId, candidateId)));
      }
    }
    res.json({ success: true });
  } catch (e: any) {
    res.status(500).json({ error: e.message || "Failed to update schedules" });
  }
});

// ── Merge 2 Candidates / Applications ─────────────────────────────────────────
router.post(
  "/candidates/merge",
  requireAuth,
  requireRole("super_admin", "program_admin", "central_exam_coordinator"),
  async (req, res) => {
    try {
      const { primaryId, secondaryId, deleteSecondary } = req.body;
      const primIdNum = Number(primaryId);
      const secIdNum = Number(secondaryId);

      if (!primIdNum || !secIdNum || primIdNum === secIdNum) {
        return res.status(400).json({ error: "Please select two distinct candidates to merge." });
      }

      const [prim] = await db.select().from(candidatesTable).where(eq(candidatesTable.id, primIdNum));
      const [sec] = await db.select().from(candidatesTable).where(eq(candidatesTable.id, secIdNum));

      if (!prim || !sec) {
        return res.status(404).json({ error: "One or both candidates could not be found." });
      }

      // 1. Re-point Applications
      await db.update(applicationsTable).set({ candidateId: prim.id }).where(eq(applicationsTable.candidateId, sec.id));

      // 2. Re-point Preferences (without duplicate conflicts)
      const existingPrefs = await db.select().from(candidatePreferencesTable).where(eq(candidatePreferencesTable.candidateId, prim.id));
      const secPrefs = await db.select().from(candidatePreferencesTable).where(eq(candidatePreferencesTable.candidateId, sec.id));
      let nextOrder = existingPrefs.length > 0 ? Math.max(...existingPrefs.map((p) => p.preferenceOrder)) + 1 : 1;

      for (const sp of secPrefs) {
        const alreadyHas = existingPrefs.some((ep) => ep.specialityId === sp.specialityId);
        if (!alreadyHas) {
          await db.insert(candidatePreferencesTable).values({
            candidateId: prim.id,
            specialityId: sp.specialityId,
            preferenceOrder: nextOrder++,
          }).onConflictDoNothing().catch(() => {});
        }
      }
      await db.delete(candidatePreferencesTable).where(eq(candidatePreferencesTable.candidateId, sec.id)).catch(() => {});

      // 3. Re-point Interview Scores, Documents, Exams & Doctor Assignments
      await db.update(interviewScoresTable).set({ candidateId: prim.id }).where(eq(interviewScoresTable.candidateId, sec.id)).catch(() => {});
      await db.update(documentsTable).set({ candidateId: prim.id }).where(eq(documentsTable.candidateId, sec.id)).catch(() => {});
      await db.update(examAttemptsTable).set({ candidateId: prim.id }).where(eq(examAttemptsTable.candidateId, sec.id)).catch(() => {});
      await db.update(doctorAssignmentsTable).set({ candidateId: prim.id }).where(eq(doctorAssignmentsTable.candidateId, sec.id)).catch(() => {});
      await db.update(candidateExamAssignmentsTable).set({ candidateId: prim.id }).where(eq(candidateExamAssignmentsTable.candidateId, sec.id)).catch(() => {});
      await db.update(batchCandidatesTable).set({ candidateId: prim.id }).where(eq(batchCandidatesTable.candidateId, sec.id)).catch(() => {});
      await db.update(applicationSubmissionsTable).set({ candidateId: prim.id }).where(eq(applicationSubmissionsTable.candidateId, sec.id)).catch(() => {});

      // 4. Merge demographic / score attributes
      const highestMcq = Math.max(parseFloat(prim.mcqScore || "0"), parseFloat(sec.mcqScore || "0"));
      const highestPsycho = Math.max(parseFloat(prim.psychometricScore || "0"), parseFloat(sec.psychometricScore || "0"));

      await db.update(candidatesTable).set({
        phone: prim.phone || sec.phone,
        dateOfBirth: prim.dateOfBirth || sec.dateOfBirth,
        gender: prim.gender || sec.gender,
        qualification: prim.qualification || sec.qualification,
        collegeName: prim.collegeName || sec.collegeName,
        address: prim.address || sec.address,
        unitId: prim.unitId || sec.unitId,
        mcqScore: highestMcq > 0 ? String(highestMcq) : prim.mcqScore || sec.mcqScore,
        psychometricScore: highestPsycho > 0 ? String(highestPsycho) : prim.psychometricScore || sec.psychometricScore,
      }).where(eq(candidatesTable.id, prim.id));

      // 5. Permanently delete secondary candidate so old profile is removed
      await db.delete(candidatesTable).where(eq(candidatesTable.id, sec.id));

      const mergedCand = await fullCandidate(prim);

      return res.json({
        success: true,
        message: `Successfully merged Candidate ${sec.candidateCode} (${sec.fullName}) into ${prim.candidateCode} (${prim.fullName})`,
        primaryCandidate: mergedCand,
      });
    } catch (err: any) {
      console.error("[merge-candidates] error:", err);
      return res.status(500).json({ error: "Failed to merge candidates", details: err.message });
    }
  }
);

export default router;
