import { eq, sql } from "drizzle-orm";
import {
  db,
  candidatesTable,
  candidatePreferencesTable,
  applicationsTable,
  documentsTable,
  examAttemptsTable,
  candidateExamAssignmentsTable,
  batchCandidatesTable,
  doctorAssignmentsTable,
  interviewScoresTable,
  vivaScoreOverridesTable,
  candidateMcqScoresTable,
  applicationSubmissionsTable,
  specialitiesTable,
  auditLogsTable,
} from "@workspace/db";

export interface CandidateMcqSummary {
  specialityId: number;
  specialityName: string;
  score: number;
  commonScore: number | null;
  specialityPartScore: number | null;
  maxScore: number;
}

export interface DuplicateCandidateMember {
  id: number;
  candidateCode: string;
  fullName: string;
  email: string;
  phone: string | null;
  status: string;
  isAbsent: boolean;
  submissionCount: number;
  isOrphan: boolean;
  specialities: string[];
  mcqScore: string | null;
  mcqScoresBySpec: CandidateMcqSummary[];
  vivaCount: number;
  psychometricScore: string | null;
  createdAt: string;
}

export interface DuplicateCandidateGroup {
  groupKey: string;
  matchReasons: string[];
  recommendedPrimaryId: number;
  members: DuplicateCandidateMember[];
}

export function normalizePhoneLast10(phone?: string | null): string {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length >= 10) return digits.slice(-10);
  if (digits.length >= 7) return digits;
  return "";
}

export function normalizeCandidateName(name?: string | null): string {
  return String(name || "")
    .toLowerCase()
    .trim()
    .replace(/^dr\.?\s+/i, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeEmail(email?: string | null): string {
  return String(email || "").toLowerCase().trim();
}

const STATUS_RANK: Record<string, number> = {
  allocated: 7,
  selected: 6,
  waitlisted: 5,
  interviewed: 4,
  exam_completed: 3,
  approved: 2,
  pending: 1,
  rejected: 0,
};

/**
 * Detects potential duplicate candidate records by shared email, last-10-digit phone,
 * or normalized full name, and flags orphan rows missing from application_submissions.
 */
export async function detectDuplicateCandidates(): Promise<{
  groups: DuplicateCandidateGroup[];
  totalDuplicatesCount: number;
}> {
  const [candidates, specs, prefs, mcqRows, interviewRows, subRows] = await Promise.all([
    db.select().from(candidatesTable).where(eq(candidatesTable.isMock, false)),
    db.select().from(specialitiesTable),
    db.select().from(candidatePreferencesTable),
    db.select().from(candidateMcqScoresTable),
    db.select({ id: interviewScoresTable.id, candidateId: interviewScoresTable.candidateId }).from(interviewScoresTable),
    db.select({
      id: applicationSubmissionsTable.id,
      candidateId: applicationSubmissionsTable.candidateId,
      email: applicationSubmissionsTable.email,
    }).from(applicationSubmissionsTable),
  ]);

  const specNameMap = new Map<number, string>();
  for (const s of specs) specNameMap.set(s.id, s.name);

  const prefsByCand = new Map<number, string[]>();
  for (const p of prefs) {
    const list = prefsByCand.get(p.candidateId) || [];
    const sName = specNameMap.get(p.specialityId);
    if (sName && !list.includes(sName)) list.push(sName);
    prefsByCand.set(p.candidateId, list);
  }

  const mcqsByCand = new Map<number, CandidateMcqSummary[]>();
  for (const m of mcqRows) {
    const list = mcqsByCand.get(m.candidateId) || [];
    list.push({
      specialityId: m.specialityId,
      specialityName: specNameMap.get(m.specialityId) || `Spec #${m.specialityId}`,
      score: Number(m.score ?? 0),
      commonScore: m.commonScore != null ? Number(m.commonScore) : null,
      specialityPartScore: m.specialityPartScore != null ? Number(m.specialityPartScore) : null,
      maxScore: Number(m.maxScore ?? 40),
    });
    mcqsByCand.set(m.candidateId, list);
  }

  const vivaCountByCand = new Map<number, number>();
  for (const iv of interviewRows) {
    vivaCountByCand.set(iv.candidateId, (vivaCountByCand.get(iv.candidateId) || 0) + 1);
  }

  const subCountByCand = new Map<number, number>();
  const subCountByEmail = new Map<string, number>();
  for (const sub of subRows) {
    if (sub.candidateId) {
      subCountByCand.set(sub.candidateId, (subCountByCand.get(sub.candidateId) || 0) + 1);
    } else {
      const em = normalizeEmail(sub.email);
      if (em) subCountByEmail.set(em, (subCountByEmail.get(em) || 0) + 1);
    }
  }

  // Union-Find to group connected duplicate candidates
  const parent = new Map<number, number>();
  for (const c of candidates) parent.set(c.id, c.id);
  const find = (x: number): number => {
    let p = parent.get(x)!;
    while (p !== parent.get(p)!) p = parent.get(p)!;
    let cur = x;
    while (cur !== p) {
      const nxt = parent.get(cur)!;
      parent.set(cur, p);
      cur = nxt;
    }
    return p;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };

  const byEmail = new Map<string, number[]>();
  const byPhone = new Map<string, number[]>();
  const byName = new Map<string, number[]>();

  for (const c of candidates) {
    const em = normalizeEmail(c.email);
    if (em) {
      const arr = byEmail.get(em) || [];
      arr.push(c.id);
      byEmail.set(em, arr);
    }
    const ph = normalizePhoneLast10(c.phone);
    if (ph) {
      const arr = byPhone.get(ph) || [];
      arr.push(c.id);
      byPhone.set(ph, arr);
    }
    const nm = normalizeCandidateName(c.fullName);
    if (nm.length >= 3) {
      const arr = byName.get(nm) || [];
      arr.push(c.id);
      byName.set(nm, arr);
    }
  }

  const unionBucket = (map: Map<string, number[]>) => {
    for (const ids of map.values()) {
      if (ids.length > 1) {
        for (let i = 1; i < ids.length; i++) union(ids[0], ids[i]);
      }
    }
  };
  unionBucket(byEmail);
  unionBucket(byPhone);
  unionBucket(byName);

  const components = new Map<number, (typeof candidates)[number][]>();
  for (const c of candidates) {
    const root = find(c.id);
    const arr = components.get(root) || [];
    arr.push(c);
    components.set(root, arr);
  }

  const groups: DuplicateCandidateGroup[] = [];
  let totalDuplicatesCount = 0;

  for (const [rootId, rawMembers] of components.entries()) {
    if (rawMembers.length < 2) continue;

    const emails = new Set<string>();
    const phones = new Set<string>();
    const names = new Set<string>();
    const matchReasonsSet = new Set<string>();

    for (const m of rawMembers) {
      const em = normalizeEmail(m.email);
      const ph = normalizePhoneLast10(m.phone);
      const nm = normalizeCandidateName(m.fullName);
      if (em) {
        if (emails.has(em)) matchReasonsSet.add("Same Email");
        emails.add(em);
      }
      if (ph) {
        if (phones.has(ph)) matchReasonsSet.add("Same Phone");
        phones.add(ph);
      }
      if (nm.length >= 3) {
        if (names.has(nm)) matchReasonsSet.add("Same Name");
        names.add(nm);
      }
    }

    const enriched: DuplicateCandidateMember[] = rawMembers.map((m) => {
      const em = normalizeEmail(m.email);
      const subCount = (subCountByCand.get(m.id) || 0) + (em ? (subCountByEmail.get(em) || 0) : 0);
      return {
        id: m.id,
        candidateCode: m.candidateCode,
        fullName: m.fullName,
        email: m.email,
        phone: m.phone || null,
        status: m.status,
        isAbsent: Boolean(m.isAbsent),
        submissionCount: subCount,
        isOrphan: subCount === 0,
        specialities: prefsByCand.get(m.id) || [],
        mcqScore: m.mcqScore,
        mcqScoresBySpec: mcqsByCand.get(m.id) || [],
        vivaCount: vivaCountByCand.get(m.id) || 0,
        psychometricScore: m.psychometricScore,
        createdAt: m.createdAt instanceof Date ? m.createdAt.toISOString() : String(m.createdAt),
      };
    });

    // Sort best primary candidate first
    enriched.sort((a, b) => {
      const aHasSub = a.submissionCount > 0 ? 1 : 0;
      const bHasSub = b.submissionCount > 0 ? 1 : 0;
      if (bHasSub !== aHasSub) return bHasSub - aHasSub;

      const aMarks = a.mcqScoresBySpec.length + (a.mcqScore ? 1 : 0) + a.vivaCount + (a.psychometricScore ? 1 : 0);
      const bMarks = b.mcqScoresBySpec.length + (b.mcqScore ? 1 : 0) + b.vivaCount + (b.psychometricScore ? 1 : 0);
      if (bMarks !== aMarks) return bMarks - aMarks;

      if (b.specialities.length !== a.specialities.length) return b.specialities.length - a.specialities.length;
      return a.id - b.id;
    });

    const matchReasons = Array.from(matchReasonsSet);
    if (enriched.some((m) => m.isOrphan)) {
      matchReasons.push("Extra Record Missing From Application List");
    }

    totalDuplicatesCount += enriched.length - 1;
    groups.push({
      groupKey: `dup-${rootId}`,
      matchReasons,
      recommendedPrimaryId: enriched[0].id,
      members: enriched,
    });
  }

  // Prioritize groups with orphans or phone/email match
  groups.sort((a, b) => {
    const aScore = (a.matchReasons.includes("Same Email") ? 4 : 0) + (a.matchReasons.includes("Same Phone") ? 3 : 0) + (a.members.some((m) => m.isOrphan) ? 2 : 0);
    const bScore = (b.matchReasons.includes("Same Email") ? 4 : 0) + (b.matchReasons.includes("Same Phone") ? 3 : 0) + (b.members.some((m) => m.isOrphan) ? 2 : 0);
    if (bScore !== aScore) return bScore - aScore;
    return (a.members[0]?.fullName || "").localeCompare(b.members[0]?.fullName || "");
  });

  return { groups, totalDuplicatesCount };
}

export interface SafeMergeOptions {
  primaryId: number;
  secondaryId: number;
  actor?: {
    userId?: number | null;
    email?: string | null;
    fullName?: string | null;
    ipAddress?: string | null;
  };
  extraUpdates?: Partial<{
    qualification: string | null;
    collegeName: string | null;
    address: string | null;
    phone: string | null;
    status: (typeof candidatesTable.$inferSelect)["status"];
  }>;
}

/**
 * Transactionally merges secondaryId into primaryId without dropping per-speciality MCQ,
 * split common/speciality MCQ parts, Viva, Mind Matters, preferences, applications, or submissions.
 */
export async function safeMergeCandidates({
  primaryId,
  secondaryId,
  actor,
  extraUpdates,
}: SafeMergeOptions) {
  if (!primaryId || !secondaryId || primaryId === secondaryId) {
    throw new Error("Please provide two distinct candidate IDs to merge.");
  }

  return await db.transaction(async (tx) => {
    const [prim] = await tx.select().from(candidatesTable).where(eq(candidatesTable.id, primaryId));
    const [sec] = await tx.select().from(candidatesTable).where(eq(candidatesTable.id, secondaryId));

    if (!prim || !sec) {
      throw new Error("One or both candidates could not be found.");
    }

    // 1. Backfill any legacy candidates.mcq_score onto candidate_mcq_scores for BOTH prim and sec
    //    before merging so neither record's legacy MCQ score is shadowed or lost.
    for (const c of [prim, sec]) {
      const legacyNum = c.mcqScore !== null && c.mcqScore !== "" ? Number(c.mcqScore) : NaN;
      if (!isNaN(legacyNum) && legacyNum > 0) {
        await tx.execute(sql`
          INSERT INTO candidate_mcq_scores (candidate_id, speciality_id, score, max_score, entered_by, updated_at)
          SELECT ${c.id}, sp.speciality_id, ${legacyNum}, 40, ${actor?.userId ?? null}, NOW()
          FROM (
            SELECT speciality_id FROM candidate_preferences WHERE candidate_id = ${c.id}
            UNION
            SELECT speciality_id FROM applications WHERE candidate_id = ${c.id}
          ) sp
          ON CONFLICT (candidate_id, speciality_id) DO NOTHING
        `);
      }
    }

    // 2. Merge per-speciality candidate_mcq_scores (preserving common_score & speciality_part_score)
    const primMcqs = await tx.select().from(candidateMcqScoresTable).where(eq(candidateMcqScoresTable.candidateId, prim.id));
    const secMcqs = await tx.select().from(candidateMcqScoresTable).where(eq(candidateMcqScoresTable.candidateId, sec.id));
    const primMcqBySpec = new Map<number, (typeof primMcqs)[number]>();
    for (const row of primMcqs) primMcqBySpec.set(row.specialityId, row);

    for (const sRow of secMcqs) {
      const pRow = primMcqBySpec.get(sRow.specialityId);
      if (pRow) {
        const mergedCommon = pRow.commonScore ?? sRow.commonScore ?? null;
        const mergedPart = pRow.specialityPartScore ?? sRow.specialityPartScore ?? null;
        const splitSum = mergedCommon != null && mergedPart != null ? Number(mergedCommon) + Number(mergedPart) : null;
        const mergedScore = Math.max(Number(pRow.score ?? 0), Number(sRow.score ?? 0), splitSum ?? 0);
        const mergedMax = Math.max(Number(pRow.maxScore ?? 40), Number(sRow.maxScore ?? 40));

        await tx
          .update(candidateMcqScoresTable)
          .set({
            score: mergedScore,
            commonScore: mergedCommon,
            specialityPartScore: mergedPart,
            maxScore: mergedMax,
            enteredBy: pRow.enteredBy ?? sRow.enteredBy,
            updatedAt: new Date(),
          })
          .where(eq(candidateMcqScoresTable.id, pRow.id));

        await tx.delete(candidateMcqScoresTable).where(eq(candidateMcqScoresTable.id, sRow.id));
      } else {
        await tx
          .update(candidateMcqScoresTable)
          .set({ candidateId: prim.id })
          .where(eq(candidateMcqScoresTable.id, sRow.id));
      }
    }

    // 3. Merge candidate_preferences safely (preserving existing preference order, appending new ones)
    const primPrefs = await tx.select().from(candidatePreferencesTable).where(eq(candidatePreferencesTable.candidateId, prim.id));
    const secPrefs = await tx.select().from(candidatePreferencesTable).where(eq(candidatePreferencesTable.candidateId, sec.id));
    const primPrefSpecs = new Set(primPrefs.map((p) => p.specialityId));
    let nextPrefOrder = primPrefs.length > 0 ? Math.max(...primPrefs.map((p) => p.preferenceOrder)) + 1 : 1;

    for (const sp of secPrefs) {
      if (!primPrefSpecs.has(sp.specialityId)) {
        await tx
          .update(candidatePreferencesTable)
          .set({ candidateId: prim.id, preferenceOrder: nextPrefOrder++ })
          .where(eq(candidatePreferencesTable.id, sp.id));
        primPrefSpecs.add(sp.specialityId);
      } else {
        await tx.delete(candidatePreferencesTable).where(eq(candidatePreferencesTable.id, sp.id));
      }
    }

    // 4. Merge applications safely (avoiding unique (candidate_id, speciality_id) conflicts)
    const primApps = await tx.select().from(applicationsTable).where(eq(applicationsTable.candidateId, prim.id));
    const secApps = await tx.select().from(applicationsTable).where(eq(applicationsTable.candidateId, sec.id));
    const primAppBySpec = new Map<number, (typeof primApps)[number]>();
    for (const a of primApps) primAppBySpec.set(a.specialityId, a);

    for (const sa of secApps) {
      const pa = primAppBySpec.get(sa.specialityId);
      if (pa) {
        await tx
          .update(applicationsTable)
          .set({
            hallTicketNumber: pa.hallTicketNumber || sa.hallTicketNumber,
            batchId: pa.batchId ?? sa.batchId,
            interviewSlot: pa.interviewSlot || sa.interviewSlot,
            status: (STATUS_RANK[pa.status] ?? 0) >= (STATUS_RANK[sa.status] ?? 0) ? pa.status : sa.status,
          })
          .where(eq(applicationsTable.id, pa.id));
        await tx.delete(applicationsTable).where(eq(applicationsTable.id, sa.id));
      } else {
        await tx.update(applicationsTable).set({ candidateId: prim.id }).where(eq(applicationsTable.id, sa.id));
      }
    }

    // 5. Merge interview_scores safely (deduplicate if exact same doctor+speciality exists on prim, keeping higher score)
    const primIvs = await tx.select().from(interviewScoresTable).where(eq(interviewScoresTable.candidateId, prim.id));
    const secIvs = await tx.select().from(interviewScoresTable).where(eq(interviewScoresTable.candidateId, sec.id));
    const primIvByKey = new Map<string, (typeof primIvs)[number]>();
    for (const iv of primIvs) {
      primIvByKey.set(`${iv.doctorId}:${iv.specialityId ?? 0}`, iv);
    }
    for (const siv of secIvs) {
      const key = `${siv.doctorId}:${siv.specialityId ?? 0}`;
      const piv = primIvByKey.get(key);
      if (piv) {
        if (siv.score > piv.score || (!piv.remarks && siv.remarks)) {
          await tx
            .update(interviewScoresTable)
            .set({
              score: Math.max(piv.score, siv.score),
              remarks: piv.remarks || siv.remarks,
              lastModifiedAt: new Date(),
            })
            .where(eq(interviewScoresTable.id, piv.id));
        }
        await tx.delete(interviewScoresTable).where(eq(interviewScoresTable.id, siv.id));
      } else {
        await tx.update(interviewScoresTable).set({ candidateId: prim.id }).where(eq(interviewScoresTable.id, siv.id));
      }
    }

    // 6. Merge viva_score_overrides (unique (candidate_id, speciality_id))
    const primOverrides = await tx.select().from(vivaScoreOverridesTable).where(eq(vivaScoreOverridesTable.candidateId, prim.id));
    const secOverrides = await tx.select().from(vivaScoreOverridesTable).where(eq(vivaScoreOverridesTable.candidateId, sec.id));
    const primOverrideSpecs = new Set(primOverrides.map((o) => o.specialityId ?? 0));
    for (const so of secOverrides) {
      if (primOverrideSpecs.has(so.specialityId ?? 0)) {
        await tx.delete(vivaScoreOverridesTable).where(eq(vivaScoreOverridesTable.id, so.id));
      } else {
        await tx.update(vivaScoreOverridesTable).set({ candidateId: prim.id }).where(eq(vivaScoreOverridesTable.id, so.id));
      }
    }

    // 7. Merge panel_queue safely (unique (panel_id, candidate_id))
    await tx.execute(sql`
      UPDATE panel_queue pq
      SET candidate_id = ${prim.id}
      WHERE pq.candidate_id = ${sec.id}
        AND NOT EXISTS (
          SELECT 1 FROM panel_queue pq2
          WHERE pq2.panel_id = pq.panel_id AND pq2.candidate_id = ${prim.id}
        )
    `);
    await tx.execute(sql`DELETE FROM panel_queue WHERE candidate_id = ${sec.id}`);

    // 8. Merge batch_candidates safely (unique (batch_id, candidate_id))
    const primBatches = await tx.select().from(batchCandidatesTable).where(eq(batchCandidatesTable.candidateId, prim.id));
    const secBatches = await tx.select().from(batchCandidatesTable).where(eq(batchCandidatesTable.candidateId, sec.id));
    const primBatchSet = new Set(primBatches.map((b) => b.batchId));
    for (const sb of secBatches) {
      if (primBatchSet.has(sb.batchId)) {
        await tx.delete(batchCandidatesTable).where(eq(batchCandidatesTable.id, sb.id));
      } else {
        await tx.update(batchCandidatesTable).set({ candidateId: prim.id }).where(eq(batchCandidatesTable.id, sb.id));
      }
    }

    // 9. Merge doctor_assignments safely (avoid duplicate (doctor_id, speciality_id))
    await tx.execute(sql`
      UPDATE doctor_assignments da
      SET candidate_id = ${prim.id}
      WHERE da.candidate_id = ${sec.id}
        AND NOT EXISTS (
          SELECT 1 FROM doctor_assignments da2
          WHERE da2.candidate_id = ${prim.id}
            AND da2.doctor_id = da.doctor_id
            AND COALESCE(da2.speciality_id, 0) = COALESCE(da.speciality_id, 0)
        )
    `);
    await tx.delete(doctorAssignmentsTable).where(eq(doctorAssignmentsTable.candidateId, sec.id));

    // 10. Re-point remaining non-unique FK tables
    await tx.execute(sql`UPDATE doctor_panel_status SET current_candidate_id = ${prim.id} WHERE current_candidate_id = ${sec.id}`);
    await tx.execute(sql`UPDATE interview_scores_audit SET candidate_id = ${prim.id} WHERE candidate_id = ${sec.id}`);
    await tx.execute(sql`UPDATE allocations SET candidate_id = ${prim.id} WHERE candidate_id = ${sec.id}`);
    await tx.update(documentsTable).set({ candidateId: prim.id }).where(eq(documentsTable.candidateId, sec.id));
    await tx.update(examAttemptsTable).set({ candidateId: prim.id }).where(eq(examAttemptsTable.candidateId, sec.id));
    await tx.update(candidateExamAssignmentsTable).set({ candidateId: prim.id }).where(eq(candidateExamAssignmentsTable.candidateId, sec.id));
    await tx.update(applicationSubmissionsTable).set({ candidateId: prim.id }).where(eq(applicationSubmissionsTable.candidateId, sec.id));

    // 11. Merge candidate profile demographics, scores & status onto prim
    const mergedMcqsAfter = await tx.select().from(candidateMcqScoresTable).where(eq(candidateMcqScoresTable.candidateId, prim.id));
    const maxMergedMcq = Math.max(
      parseFloat(prim.mcqScore || "0") || 0,
      parseFloat(sec.mcqScore || "0") || 0,
      ...mergedMcqsAfter.map((m) => Number(m.score ?? 0))
    );
    const maxPsycho = Math.max(
      parseFloat(prim.psychometricScore || "0") || 0,
      parseFloat(sec.psychometricScore || "0") || 0
    );
    const hasValidMcq =
      prim.mcqScore !== null && prim.mcqScore !== "" ||
      sec.mcqScore !== null && sec.mcqScore !== "" ||
      mergedMcqsAfter.length > 0;
    const hasValidPsycho =
      (prim.psychometricScore !== null && prim.psychometricScore !== "") ||
      (sec.psychometricScore !== null && sec.psychometricScore !== "");

    const bestStatus = (STATUS_RANK[prim.status] ?? 0) >= (STATUS_RANK[sec.status] ?? 0) ? prim.status : sec.status;

    await tx
      .update(candidatesTable)
      .set({
        phone: extraUpdates?.phone ?? prim.phone ?? sec.phone,
        dateOfBirth: prim.dateOfBirth || sec.dateOfBirth,
        gender: prim.gender || sec.gender,
        qualification: extraUpdates?.qualification ?? prim.qualification ?? sec.qualification,
        collegeName: extraUpdates?.collegeName ?? prim.collegeName ?? sec.collegeName,
        address: extraUpdates?.address ?? prim.address ?? sec.address,
        unitId: prim.unitId || sec.unitId,
        status: extraUpdates?.status ?? bestStatus,
        isAbsent: Boolean(prim.isAbsent && sec.isAbsent),
        mcqScore: hasValidMcq ? String(maxMergedMcq) : null,
        psychometricScore: hasValidPsycho ? String(maxPsycho) : null,
        updatedAt: new Date(),
      })
      .where(eq(candidatesTable.id, prim.id));

    // 12. Delete secondary candidate safely now that every child reference is moved/deduplicated
    await tx.delete(candidatesTable).where(eq(candidatesTable.id, sec.id));

    // 13. Audit log entry
    await tx.insert(auditLogsTable).values({
      userId: actor?.userId ?? null,
      userEmail: actor?.email || "system",
      userName: actor?.fullName || actor?.email || "System",
      action: "CANDIDATE_SAFE_MERGE",
      tableName: "candidates",
      recordId: prim.id,
      details: `Safe-merged duplicate candidate ${sec.candidateCode} (${sec.fullName}, ID ${sec.id}) into ${prim.candidateCode} (${prim.fullName}, ID ${prim.id}).`,
      ipAddress: actor?.ipAddress ?? null,
    } as any);

    const [updatedPrim] = await tx.select().from(candidatesTable).where(eq(candidatesTable.id, prim.id));
    return { primary: updatedPrim, mergedSecondary: sec };
  });
}
