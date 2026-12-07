import { 
  readDb, 
  candidatesTable, 
  candidatePreferencesTable, 
  applicationsTable,
  batchCandidatesTable,
  examAttemptsTable, 
  examsTable, 
  interviewScoresTable, 
  specialitiesTable, 
  globalSettingsTable,
  applicationSubmissionsTable,
  vivaScoreOverridesTable,
  candidateMcqScoresTable,
} from "@workspace/db";
import { eq, inArray, or, sql } from "drizzle-orm";
import { getSpecialityRubric, FELLOWSHIP_TOTAL_MAX, type SpecialityRubric } from "./rubrics";

export type CandidateScore = {
  candidateId: number;
  candidateCode: string;
  fullName: string;
  mcqScore: number;
  psychometricScore: number;
  interviewScore: number; // Candidate's highest average interview score
  totalScore: number;     // Candidate's highest aggregate merit score
  preferenceSpecIds: number[];
  overallRank: number;
  specialityRanks: Record<number, number>; // specialityId -> rank
  specialityScores: Record<number, number>; // specialityId -> total score (/110)
  specialityMcqScores: Record<number, number>; // specialityId -> MCQ score (/25 or /40)
  specialityMcqParts: Record<number, { commonScore: number | null; specialityPartScore: number | null }>;
  specialityInterviewScores: Record<number, number>; // specialityId -> average interview score (/60 or /75)
  specialityRubrics: Record<number, SpecialityRubric>;
  specialityVivaStatus: Record<number, "complete" | "pending" | "override">; // specialityId -> status
  specialityEnabledDoctorCount: Record<number, number>; // specialityId -> count
  segmentRanks: Record<string, number>; // segmentName -> rank
  preferredLocations: Record<number, string[]>; // specialityId -> ordered locations
  appliedAt: string;
};

// Map speciality to segment
export function getSpecialitySegment(specName: string): "Retina" | "Anterior" {
  const lower = specName.toLowerCase();
  if (lower.includes("retina") || lower.includes("vitreo")) {
    return "Retina";
  }
  return "Anterior";
}


export async function computeScoresForProgram(programId: number, isMock?: boolean): Promise<CandidateScore[]> {
  const specs = await readDb.select().from(specialitiesTable).where(eq(specialitiesTable.programId, programId));
  const programSpecIds = specs.map((s) => s.id);
  const programSpecSet = new Set(programSpecIds);

  if (programSpecIds.length === 0) return [];

  const [prefs, apps] = await Promise.all([
    readDb.select().from(candidatePreferencesTable).where(inArray(candidatePreferencesTable.specialityId, programSpecIds)),
    readDb.select().from(applicationsTable).where(inArray(applicationsTable.specialityId, programSpecIds)),
  ]);
  const candidateIds = [...new Set([...prefs.map((p) => p.candidateId), ...apps.map((a) => a.candidateId)])];

  if (candidateIds.length === 0) return [];

  let candidates = await readDb.select().from(candidatesTable).where(inArray(candidatesTable.id, candidateIds));
  if (typeof isMock === "boolean") {
    candidates = candidates.filter((c) => c.isMock === isMock && c.status !== "rejected" && !c.isAbsent);
  } else {
    candidates = candidates.filter((c) => c.status !== "rejected" && !c.isAbsent);
  }
  const activeCandIds = candidates.map((c) => c.id);
  if (activeCandIds.length === 0) return [];

  const exams = await readDb.select().from(examsTable);
  const attempts = await readDb.select().from(examAttemptsTable).where(inArray(examAttemptsTable.candidateId, activeCandIds));
  const interviews = await readDb.select().from(interviewScoresTable).where(inArray(interviewScoresTable.candidateId, activeCandIds));
  const overrides = await readDb.select().from(vivaScoreOverridesTable).where(inArray(vivaScoreOverridesTable.candidateId, activeCandIds));
  const batchMarks = await readDb.select().from(batchCandidatesTable).where(inArray(batchCandidatesTable.candidateId, activeCandIds));
  const specMcqRows = await readDb.select().from(candidateMcqScoresTable).where(inArray(candidateMcqScoresTable.candidateId, activeCandIds));
  const mcqByCandAndSpec = new Map<string, { score: number; commonScore: number | null; specialityPartScore: number | null }>();
  for (const r of specMcqRows) {
    mcqByCandAndSpec.set(`${r.candidateId}:${r.specialityId}`, {
      score: Number(r.score),
      commonScore: r.commonScore != null ? Number(r.commonScore) : null,
      specialityPartScore: r.specialityPartScore != null ? Number(r.specialityPartScore) : null,
    });
  }
  
  const emails = candidates.map(c => c.email.toLowerCase().trim()).filter(Boolean);
  const submissions = emails.length > 0 
    ? await readDb.select().from(applicationSubmissionsTable).where(
      or(
        inArray(applicationSubmissionsTable.candidateId, candidateIds),
        inArray(sql`LOWER(email)`, emails)
      )
    )
    : await readDb.select().from(applicationSubmissionsTable).where(inArray(applicationSubmissionsTable.candidateId, candidateIds));

  const result: CandidateScore[] = [];

  const panelQuery = await readDb.execute(sql`
    SELECT ip.id, ip.name, ip.room_number, ip.speciality_id, ip.is_mind_matter, ipm.doctor_id
    FROM interview_panels ip
    LEFT JOIN interview_panel_members ipm ON ip.id = ipm.panel_id
  `);
  const allPanels = panelQuery.rows as Array<Record<string, any>>;

  const isMindMatterScore = (s: { doctorId: number; specialityId: number | null }) => {
    if (s.specialityId === null || s.specialityId === undefined) return true;
    return allPanels.some(panel => panel.doctor_id === s.doctorId && panel.is_mind_matter === true);
  };

  // ── Multi-doctor averaging: load marks_entry_enabled doctors once ─────────
  // Build a set of enabled doctor IDs per speciality so the averaging step
  // only counts scores from enabled doctors (not all panel members).
  const enabledDoctorsRaw = (await readDb.execute(sql`
    SELECT ipm.doctor_id, ip.speciality_id
    FROM interview_panel_members ipm
    JOIN interview_panels ip ON ip.id = ipm.panel_id
    WHERE ipm.marks_entry_enabled = TRUE AND ip.is_mind_matter = FALSE
  `)).rows as Array<{ doctor_id: number; speciality_id: number | null }>;

  // enabledDoctorsPerSpec: specialityId → Set<doctorId>
  const enabledDoctorsPerSpec = new Map<number | null, Set<number>>();
  for (const row of enabledDoctorsRaw) {
    const key = row.speciality_id;
    if (!enabledDoctorsPerSpec.has(key)) enabledDoctorsPerSpec.set(key, new Set());
    enabledDoctorsPerSpec.get(key)!.add(row.doctor_id);
  }

  const isEnabledForSpec = (doctorId: number, specId: number | null): boolean => {
    const set = enabledDoctorsPerSpec.get(specId);
    return set ? set.has(doctorId) : false;
  };
  // ─────────────────────────────────────────────────────────────────────────

  // Build high performance indexing maps to replace linear search operations
  const prefsByCandidate = new Map<number, typeof prefs>();
  for (const p of prefs) {
    if (!prefsByCandidate.has(p.candidateId)) {
      prefsByCandidate.set(p.candidateId, []);
    }
    prefsByCandidate.get(p.candidateId)!.push(p);
  }

  const appsByCandidate = new Map<number, typeof apps>();
  for (const a of apps) {
    if (!appsByCandidate.has(a.candidateId)) {
      appsByCandidate.set(a.candidateId, []);
    }
    appsByCandidate.get(a.candidateId)!.push(a);
  }

  const batchByCandidate = new Map<number, typeof batchMarks>();
  for (const b of batchMarks) {
    if (!batchByCandidate.has(b.candidateId)) {
      batchByCandidate.set(b.candidateId, []);
    }
    batchByCandidate.get(b.candidateId)!.push(b);
  }

  const attemptsByCandidate = new Map<number, typeof attempts>();
  for (const a of attempts) {
    if (!attemptsByCandidate.has(a.candidateId)) {
      attemptsByCandidate.set(a.candidateId, []);
    }
    attemptsByCandidate.get(a.candidateId)!.push(a);
  }

  const interviewsByCandidate = new Map<number, typeof interviews>();
  for (const i of interviews) {
    if (!interviewsByCandidate.has(i.candidateId)) {
      interviewsByCandidate.set(i.candidateId, []);
    }
    interviewsByCandidate.get(i.candidateId)!.push(i);
  }

  const submissionsByCandidate = new Map<number, typeof submissions[0]>();
  const submissionsByEmail = new Map<string, typeof submissions[0]>();
  for (const s of submissions) {
    if (s.candidateId) submissionsByCandidate.set(s.candidateId, s);
    if (s.email) submissionsByEmail.set(s.email.toLowerCase().trim(), s);
  }

  const examsMap = new Map(exams.map((e) => [e.id, e]));

  // Compute Candidate Scores & specialty-specific values
  for (const c of candidates) {
    let candPrefs = (prefsByCandidate.get(c.id) || [])
      .filter((p) => programSpecSet.has(p.specialityId))
      .sort((a, b) => a.preferenceOrder - b.preferenceOrder);

    // Fallback to applications table if candidate_preferences has not been seeded yet
    if (candPrefs.length === 0) {
      const cApps = (appsByCandidate.get(c.id) || []).filter((a) => programSpecSet.has(a.specialityId));
      candPrefs = cApps.map((a, idx) => ({
        id: -a.id,
        candidateId: c.id,
        specialityId: a.specialityId,
        preferenceOrder: idx + 1,
        createdAt: new Date(),
      }));
    }
    if (candPrefs.length === 0) continue;

    // MCQ & Psychometric Exam Averages (manual override -> exam attempt -> batch fallback)
    const candAttempts = (attemptsByCandidate.get(c.id) || []).filter((a) => a.submittedAt != null);
    const mcqs = candAttempts.filter((a) => examsMap.get(a.examId)?.kind === "mcq");
    const psychos = candAttempts.filter((a) => examsMap.get(a.examId)?.kind?.startsWith("psychometric"));
    const candBatches = batchByCandidate.get(c.id) || [];
    const batchMcq = candBatches.find((b) => b.mcqScore != null)?.mcqScore ?? null;
    const batchPsycho = candBatches.find((b) => b.psychometricScore != null)?.psychometricScore ?? null;

    const mcqScore = c.mcqScore != null && c.mcqScore !== ""
      ? (Number(c.mcqScore) || 0)
      : mcqs.length > 0
        ? mcqs.reduce((sum, a) => sum + (a.score ?? 0), 0) / mcqs.length
        : (batchMcq ?? 0);

    // Compute candidate-wide Mind Matter score (chronological so latest single score wins)
    const candInterviews = [...(interviewsByCandidate.get(c.id) || [])]
      .sort((a, b) => new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime());
    const mmInterviews = candInterviews.filter((i) => isMindMatterScore(i));
    const singleMindMatter = mmInterviews.length > 0
      ? mmInterviews[mmInterviews.length - 1]!.score // Take the single entered Mind Matter score (out of 10)
      : null;

    const psychoScore = singleMindMatter !== null
      ? singleMindMatter
      : (c.psychometricScore != null && c.psychometricScore !== ""
        ? (Number(c.psychometricScore) || 0)
        : (psychos.length > 0 && psychos[0]!.score != null ? psychos[0]!.score : (batchPsycho ?? 0)));

    // Handle multiple submissions by selecting the LATEST submission by submittedAt
    const sub = submissionsByCandidate.get(c.id) || (c.email ? submissionsByEmail.get(c.email.toLowerCase().trim()) : null);

    const appliedAt = sub?.submittedAt ? sub.submittedAt.toISOString() : (c.createdAt ? new Date(c.createdAt).toISOString() : new Date().toISOString());

    // Parse location preferences from submission centerPreference
    const preferredLocations: Record<number, string[]> = {};
    let parsedCp: Record<string, any> = {};
    if (sub?.centerPreference) {
      try {
        parsedCp = JSON.parse(sub.centerPreference);
      } catch {}
    }

    const specialityScores: Record<number, number> = {};
    const specialityMcqScores: Record<number, number> = {};
    const specialityMcqParts: Record<number, { commonScore: number | null; specialityPartScore: number | null }> = {};
    const specialityInterviewScores: Record<number, number> = {};
    const specialityRubrics: Record<number, SpecialityRubric> = {};
    const specialityVivaStatus: Record<number, "complete" | "pending" | "override"> = {};
    const specialityEnabledDoctorCount: Record<number, number> = {};

    let maxTotalScore = 0;
    let maxInterviewScore = 0;
    let primaryMcqScore = mcqScore;

    for (const p of candPrefs) {
      const spec = specs.find(s => s.id === p.specialityId);
      if (!spec) continue;
      const rubric = getSpecialityRubric(spec.name);
      specialityRubrics[p.specialityId] = rubric;
      const perSpecMcq = mcqByCandAndSpec.get(`${c.id}:${p.specialityId}`);
      const effectiveSpecMcq = perSpecMcq !== undefined
        ? perSpecMcq.score
        : Math.min(mcqScore, rubric.mcqMax);
      specialityMcqScores[p.specialityId] = effectiveSpecMcq;
      specialityMcqParts[p.specialityId] = {
        commonScore: perSpecMcq?.commonScore ?? null,
        specialityPartScore: perSpecMcq?.specialityPartScore ?? null,
      };
      if (p.preferenceOrder === 1 || primaryMcqScore === 0) {
        primaryMcqScore = effectiveSpecMcq;
      }

      let locations: string[] = [];
      let rawLocVal: any = null;

      if (parsedCp && parsedCp[spec.name]) {
        rawLocVal = parsedCp[spec.name];
      } else if (sub?.centerPreference) {
        try {
          const directParsed = JSON.parse(sub.centerPreference);
          if (directParsed && typeof directParsed === "object" && !Array.isArray(directParsed)) {
            rawLocVal = directParsed[spec.name];
          } else {
            rawLocVal = sub.centerPreference;
          }
        } catch {
          rawLocVal = sub.centerPreference;
        }
      }

      if (!rawLocVal) {
        const customUnitKey = `unit_${spec.name.toLowerCase().replace(/[^a-z0-9]/g, "_")}`;
        rawLocVal = sub?.customAnswers?.[customUnitKey];
      }

      if (rawLocVal) {
        if (Array.isArray(rawLocVal)) {
          locations = rawLocVal;
        } else if (typeof rawLocVal === "string") {
          locations = rawLocVal.split(",").map(l => l.trim()).filter(Boolean);
        } else {
          locations = [String(rawLocVal)];
        }
      }
      
      preferredLocations[p.specialityId] = locations
        .map(l => l.trim())
        .filter(l => l && l.toLowerCase() !== "not applicable" && l.toLowerCase() !== "none");

      // Check coordinator override score
      const overrideEntry = overrides.find(o => o.candidateId === c.id && o.specialityId === p.specialityId);
      let avgInterview = 0;
      let vivaStatus: "complete" | "pending" | "override" = "complete";
      
      const enabledDocIds = enabledDoctorsPerSpec.get(p.specialityId) || new Set<number>();
      const expectedCount = enabledDocIds.size;

      if (overrideEntry) {
        avgInterview = overrideEntry.overrideScore;
        vivaStatus = "override";
      } else {
        // Single Specialty Panel Score — NO multi-doctor averaging required.
        // One doctor from the panel enters a single score (max 50).
        const specInterviews = candInterviews.filter(
          (i) => i.specialityId === p.specialityId && !isMindMatterScore(i)
        );

        if (specInterviews.length > 0) {
          // Take the single entered panel score (latest if multiple)
          avgInterview = specInterviews[specInterviews.length - 1]!.score;
          vivaStatus = "complete";
        } else {
          avgInterview = 0;
          vivaStatus = "pending";
        }
      }

      // Sum raw scores directly to get final total score (Retina/Anterior4: 40+60+10=110; IOL/Phaco: 25+75+10=110)
      const specTotalScore = effectiveSpecMcq + psychoScore + avgInterview;

      specialityScores[p.specialityId] = specTotalScore;
      specialityInterviewScores[p.specialityId] = avgInterview;
      specialityVivaStatus[p.specialityId] = vivaStatus;
      specialityEnabledDoctorCount[p.specialityId] = expectedCount;

      if (vivaStatus !== "pending") {
        if (specTotalScore > maxTotalScore) maxTotalScore = specTotalScore;
        if (avgInterview > maxInterviewScore) maxInterviewScore = avgInterview;
      }
    }

    const anyVivaCompleted = Object.values(specialityVivaStatus).some((st) => st !== "pending");
    if (!anyVivaCompleted) {
      const firstSpecId = candPrefs[0]?.specialityId;
      const fallbackMcq = firstSpecId && specialityMcqScores[firstSpecId] !== undefined ? specialityMcqScores[firstSpecId] : mcqScore;
      maxTotalScore = fallbackMcq + psychoScore;
    }

    result.push({
      candidateId: c.id,
      candidateCode: c.candidateCode,
      fullName: c.fullName,
      mcqScore: primaryMcqScore,
      psychometricScore: psychoScore,
      interviewScore: maxInterviewScore,
      totalScore: maxTotalScore,
      preferenceSpecIds: candPrefs.map((p) => p.specialityId),
      overallRank: 0,
      specialityRanks: {},
      specialityScores,
      specialityMcqScores,
      specialityMcqParts,
      specialityInterviewScores,
      specialityRubrics,
      specialityVivaStatus,
      specialityEnabledDoctorCount,
      segmentRanks: {},
      preferredLocations,
      appliedAt,
    });
  }

  // Specialty-wise Dense Rank
  for (const spec of specs) {
    const specCandidates = result.filter(c => c.specialityScores[spec.id] !== undefined);
    
    // Split into graded and pending candidates
    const gradedCandidates = specCandidates.filter(c => c.specialityVivaStatus[spec.id] !== "pending");
    const pendingCandidates = specCandidates.filter(c => c.specialityVivaStatus[spec.id] === "pending");

    // Sort graded candidates by specialty score descending
    gradedCandidates.sort((a, b) => {
      const scoreA = a.specialityScores[spec.id]!;
      const scoreB = b.specialityScores[spec.id]!;
      return scoreB - scoreA;
    });

    // Dense Rank assignment: candidates with same score get same rank
    let rank = 0;
    let lastScore = -1;
    gradedCandidates.forEach((c) => {
      const score = c.specialityScores[spec.id]!;
      if (score !== lastScore) {
        rank++;
        lastScore = score;
      }
      c.specialityRanks[spec.id] = rank;
    });

    // Pending candidates get rank = null
    pendingCandidates.forEach((c) => {
      c.specialityRanks[spec.id] = null as any;
    });
  }

  return result;
}

