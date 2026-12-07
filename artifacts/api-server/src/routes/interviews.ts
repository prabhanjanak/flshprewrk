import { Router } from "express";
import { and, eq, sql, desc } from "drizzle-orm";
import { 
  db, 
  doctorAssignmentsTable, 
  interviewScoresTable, 
  candidatesTable, 
  unitsTable, 
  usersTable, 
  applicationsTable,
  applicationSubmissionsTable,
  specialitiesTable,
  batchCandidatesTable,
  batchesTable,
  auditLogsTable,
  candidatePreferencesTable,
  examAttemptsTable,
  examsTable,
  vivaScoreOverridesTable,
  candidateMcqScoresTable,
} from "@workspace/db";
import { requireAuth, requireRole } from "../middleware/auth";
import { parseSpecializationString } from "../lib/utils";
import { getSpecialityRubric, getVivaMaxForSpec, FELLOWSHIP_TOTAL_MAX } from "../lib/rubrics";
import * as XLSX from "xlsx";

const router: Router = Router();

// Doctor / Admin: get assigned candidates
router.get("/interviews/assignments", requireAuth, requireRole("doctor", "super_admin", "program_admin", "central_exam_coordinator"), async (req, res) => {
  const userId = req.user!.userId;
  const userRole = req.user!.role;
  const requestedPanelId = req.query["panelId"] ? Number(req.query["panelId"]) : null;
  const isMockMode = Boolean((req as any).isMockMode);

  // 1. Identify active panel(s) for this doctor, or all active panels for super_admin / oversight roles
  const panelQuery = userRole === "doctor"
    ? await db.execute(sql`
        SELECT ip.id as panel_id, ip.speciality_id, s.name as speciality_name, ip.name as panel_name, ip.room_number, ip.exam_date, ip.is_mind_matter
        FROM interview_panel_members ipm
        JOIN interview_panels ip ON ip.id = ipm.panel_id
        LEFT JOIN specialities s ON s.id = ip.speciality_id
        WHERE ipm.doctor_id = ${userId} AND ip.is_active = TRUE AND ip.is_mock = ${isMockMode}
        ORDER BY ip.is_mind_matter DESC, ip.id ASC
      `)
    : await db.execute(sql`
        SELECT ip.id as panel_id, ip.speciality_id, s.name as speciality_name, ip.name as panel_name, ip.room_number, ip.exam_date, ip.is_mind_matter
        FROM interview_panels ip
        LEFT JOIN specialities s ON s.id = ip.speciality_id
        WHERE ip.is_active = TRUE AND ip.is_mock = ${isMockMode}
        ORDER BY ip.is_mind_matter DESC, ip.id ASC
      `);
  const activePanels = panelQuery.rows as Array<{ panel_id: number; speciality_id: number | null; speciality_name: string | null; panel_name: string; room_number?: string | null; exam_date?: string | null; is_mind_matter?: boolean }>;
  const todayStr = new Date().toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata" }).replace(/\//g, ".");
  const activePanel = (requestedPanelId
    ? activePanels.find((p) => Number(p.panel_id) === requestedPanelId)
    : undefined)
    ?? activePanels.find((p) => p.exam_date === todayStr)
    ?? activePanels[0];
  
  const specialityId = activePanel?.speciality_id ?? null;
  const panelId = activePanel?.panel_id ?? null;

  // 2. Fetch candidates based on panel type:
  let queueEntries: Array<Record<string, unknown>> = [];

  if (activePanel?.is_mind_matter) {
    // Mind Matter Panel: All non-rejected candidates evaluated ONCE across entire cohort
    queueEntries = (await db.execute(sql`
      SELECT c.id as candidate_id, c.id as queue_id,
             CASE 
               WHEN (c.psychometric_score IS NOT NULL AND c.psychometric_score != '')
                 OR EXISTS (SELECT 1 FROM interview_scores ist WHERE ist.candidate_id = c.id AND ist.speciality_id IS NULL)
               THEN 'completed'
               ELSE 'pending'
             END as queue_status,
             c.full_name, c.candidate_code, c.email, c.phone, c.qualification, c.college_name, c.status as candidate_status,
             c.psychometric_score, c.mcq_score, c.is_absent,
             sub.id as submission_id, sub.pg_qualifications, sub.specialization, sub.photo_url
      FROM candidates c
      LEFT JOIN LATERAL (
        SELECT id, pg_qualifications, specialization, photo_url
        FROM application_submissions s
        WHERE s.candidate_id = c.id OR LOWER(TRIM(s.email)) = LOWER(TRIM(c.email))
        ORDER BY (s.candidate_id = c.id) DESC, s.submitted_at DESC
        LIMIT 1
      ) sub ON TRUE
      WHERE c.status != 'rejected' AND c.is_mock = ${isMockMode}
      ORDER BY c.full_name ASC
    `)).rows as Array<Record<string, unknown>>;
  } else if (specialityId) {
    // Speciality Panel: Merge panel_queue with all applicants who selected/applied for this speciality
    let qRows: Array<Record<string, unknown>> = [];
    if (panelId) {
      qRows = (await db.execute(sql`
        SELECT pq.id as queue_id, pq.candidate_id, pq.status as queue_status, pq.queue_position,
               c.full_name, c.candidate_code, c.email, c.phone, c.qualification, c.college_name, c.status as candidate_status,
               c.psychometric_score, c.mcq_score, c.is_absent,
               sub.id as submission_id, sub.pg_qualifications, sub.specialization, sub.photo_url
        FROM panel_queue pq
        JOIN candidates c ON c.id = pq.candidate_id
        LEFT JOIN LATERAL (
          SELECT id, pg_qualifications, specialization, photo_url
          FROM application_submissions s
          WHERE s.candidate_id = c.id OR LOWER(TRIM(s.email)) = LOWER(TRIM(c.email))
          ORDER BY (s.candidate_id = c.id) DESC, s.submitted_at DESC
          LIMIT 1
        ) sub ON TRUE
        WHERE pq.panel_id = ${panelId} AND c.status != 'rejected' AND c.is_mock = ${isMockMode}
        ORDER BY pq.queue_position ASC, pq.created_at ASC
      `)).rows as Array<Record<string, unknown>>;
    }

    const targetSpecName = (activePanel?.speciality_name ?? "").toLowerCase().trim();
    const prefRows = (await db.execute(sql`
      SELECT DISTINCT c.id as candidate_id, c.id as queue_id, 'pending' as queue_status, 9999 as queue_position,
             c.full_name, c.candidate_code, c.email, c.phone, c.qualification, c.college_name, c.status as candidate_status,
             c.psychometric_score, c.mcq_score, c.is_absent,
             sub.id as submission_id, sub.pg_qualifications, sub.specialization, sub.photo_url
      FROM candidates c
      LEFT JOIN LATERAL (
        SELECT id, pg_qualifications, specialization, photo_url
        FROM application_submissions s
        WHERE s.candidate_id = c.id OR LOWER(TRIM(s.email)) = LOWER(TRIM(c.email))
        ORDER BY (s.candidate_id = c.id) DESC, s.submitted_at DESC
        LIMIT 1
      ) sub ON TRUE
      WHERE c.status != 'rejected' AND c.is_mock = ${isMockMode}
        AND (
          EXISTS (SELECT 1 FROM candidate_preferences cp WHERE cp.candidate_id = c.id AND cp.speciality_id = ${specialityId})
          OR EXISTS (SELECT 1 FROM applications a WHERE a.candidate_id = c.id AND a.speciality_id = ${specialityId})
          OR (
            sub.specialization IS NOT NULL AND (
              LOWER(sub.specialization) LIKE '%' || LOWER(${targetSpecName}) || '%'
              OR (${targetSpecName} = 'vitreo retina' AND (LOWER(sub.specialization) LIKE '%vitreo%' OR LOWER(sub.specialization) LIKE '%vr%'))
              OR (${targetSpecName} = 'medical retina' AND (LOWER(sub.specialization) LIKE '%medical retina%' OR LOWER(sub.specialization) LIKE '%mr%'))
              OR (${targetSpecName} = 'pediatric ophthalmology' AND (LOWER(sub.specialization) LIKE '%pediatric%' OR LOWER(sub.specialization) LIKE '%paediatric%' OR LOWER(sub.specialization) LIKE '%ped%'))
              OR (${targetSpecName} = 'phaco refractive' AND (LOWER(sub.specialization) LIKE '%phaco%' OR LOWER(sub.specialization) LIKE '%pr%'))
              OR ((${targetSpecName} LIKE '%iol%' OR ${targetSpecName} LIKE '%cataract%') AND (LOWER(sub.specialization) LIKE '%iol%' OR LOWER(sub.specialization) LIKE '%cataract%'))
              OR (${targetSpecName} = 'cornea' AND LOWER(sub.specialization) LIKE '%cornea%')
              OR (${targetSpecName} = 'glaucoma' AND LOWER(sub.specialization) LIKE '%glaucoma%')
              OR (${targetSpecName} LIKE '%oculo%' AND (LOWER(sub.specialization) LIKE '%oculo%' OR LOWER(sub.specialization) LIKE '%op%'))
            )
          )
        )
      ORDER BY c.full_name ASC
    `)).rows as Array<Record<string, unknown>>;

    const seenCands = new Set<number>();
    queueEntries = [];
    for (const row of [...qRows, ...prefRows]) {
      const cid = Number(row["candidate_id"]);
      if (!seenCands.has(cid)) {
        seenCands.add(cid);
        queueEntries.push(row);
      }
    }

    // Auto-backfill panel_queue if empty
    if (panelId && qRows.length === 0 && queueEntries.length > 0) {
      for (let pos = 0; pos < queueEntries.length; pos++) {
        const cid = Number(queueEntries[pos]["candidate_id"]);
        await db.execute(sql`
          INSERT INTO panel_queue (panel_id, candidate_id, queue_position, status)
          VALUES (${panelId}, ${cid}, ${pos}, 'waiting')
          ON CONFLICT (panel_id, candidate_id) DO NOTHING
        `).catch(() => {});
      }
    }
  } else {
    // General list of approved/active candidates
    queueEntries = (await db.execute(sql`
      SELECT DISTINCT c.id as candidate_id, c.id as queue_id, 'pending' as queue_status,
             c.full_name, c.candidate_code, c.email, c.phone, c.qualification, c.college_name, c.status as candidate_status,
             c.psychometric_score, c.mcq_score, c.is_absent,
             sub.id as submission_id, sub.pg_qualifications, sub.specialization, sub.photo_url, c.created_at
      FROM candidates c
      LEFT JOIN LATERAL (
        SELECT id, pg_qualifications, specialization, photo_url
        FROM application_submissions s
        WHERE s.candidate_id = c.id OR LOWER(TRIM(s.email)) = LOWER(TRIM(c.email))
        ORDER BY (s.candidate_id = c.id) DESC, s.submitted_at DESC
        LIMIT 1
      ) sub ON TRUE
      WHERE c.status IN ('approved', 'interview_completed', 'allocated', 'pending') AND c.is_mock = ${isMockMode}
      ORDER BY c.created_at DESC
      LIMIT 100
    `)).rows as Array<Record<string, unknown>>;
  }

  // Load all scores, Mind Matter doctor IDs, MCQ fallbacks, per-speciality MCQ scores, and candidate preferences so Viva/MM never collide and 07/08 date filtering works across all specialities
  const [allScores, mmPanelDocs, allPrefSpecs, allAppSpecs, mcqAttemptRows, batchMcqRows, allSpecMcqRows] = await Promise.all([
    db.select().from(interviewScoresTable),
    db.execute(sql`
      SELECT ipm.doctor_id FROM interview_panel_members ipm
      JOIN interview_panels ip ON ip.id = ipm.panel_id
      WHERE ip.is_mind_matter = TRUE
    `),
    db.execute(sql`
      SELECT cp.candidate_id, s.name as spec_name
      FROM candidate_preferences cp
      JOIN specialities s ON s.id = cp.speciality_id
    `),
    db.execute(sql`
      SELECT a.candidate_id, s.name as spec_name
      FROM applications a
      JOIN specialities s ON s.id = a.speciality_id
    `),
    db.execute(sql`
      SELECT ea.candidate_id, AVG(ea.score)::double precision as avg_mcq
      FROM exam_attempts ea
      JOIN exams e ON e.id = ea.exam_id
      WHERE e.kind = 'mcq' AND ea.submitted_at IS NOT NULL AND ea.score IS NOT NULL
      GROUP BY ea.candidate_id
    `),
    db.execute(sql`
      SELECT candidate_id, mcq_score
      FROM batch_candidates
      WHERE mcq_score IS NOT NULL
    `),
    db.select().from(candidateMcqScoresTable),
  ]);
  const specMcqMap = new Map<string, { score: number; commonScore: number | null; specialityPartScore: number | null }>();
  const candMcqBySpecMap = new Map<number, Record<number, number>>();
  const candMcqPartsBySpecMap = new Map<number, Record<number, { commonScore: number | null; specialityPartScore: number | null; score: number }>>();
  for (const row of allSpecMcqRows) {
    const val = Number(row.score);
    if (!isNaN(val)) {
      const partObj = {
        score: val,
        commonScore: row.commonScore != null ? Number(row.commonScore) : null,
        specialityPartScore: row.specialityPartScore != null ? Number(row.specialityPartScore) : null,
      };
      specMcqMap.set(`${row.candidateId}:${row.specialityId}`, partObj);
      if (!candMcqBySpecMap.has(row.candidateId)) candMcqBySpecMap.set(row.candidateId, {});
      candMcqBySpecMap.get(row.candidateId)![row.specialityId] = val;
      if (!candMcqPartsBySpecMap.has(row.candidateId)) candMcqPartsBySpecMap.set(row.candidateId, {});
      candMcqPartsBySpecMap.get(row.candidateId)![row.specialityId] = partObj;
    }
  }
  const mcqAttemptMap = new Map<number, number>();
  for (const r of mcqAttemptRows.rows as Array<{ candidate_id: number; avg_mcq: number }>) {
    if (r.avg_mcq != null && !isNaN(Number(r.avg_mcq))) {
      mcqAttemptMap.set(Number(r.candidate_id), Math.round(Number(r.avg_mcq) * 10) / 10);
    }
  }
  const batchMcqMap = new Map<number, number>();
  for (const r of batchMcqRows.rows as Array<{ candidate_id: number; mcq_score: unknown }>) {
    const val = Number(r.mcq_score);
    if (!isNaN(val)) batchMcqMap.set(Number(r.candidate_id), val);
  }
  const candSpecsMap = new Map<number, Set<string>>();
  const addCandSpec = (cid: number, name: unknown) => {
    if (!name || !String(name).trim()) return;
    if (!candSpecsMap.has(cid)) candSpecsMap.set(cid, new Set());
    candSpecsMap.get(cid)!.add(String(name).trim());
  };
  for (const r of allPrefSpecs.rows as Array<{ candidate_id: number; spec_name: string }>) {
    addCandSpec(Number(r.candidate_id), r.spec_name);
  }
  for (const r of allAppSpecs.rows as Array<{ candidate_id: number; spec_name: string }>) {
    addCandSpec(Number(r.candidate_id), r.spec_name);
  }
  const mmDoctorIds = new Set((mmPanelDocs.rows as Array<{ doctor_id: number }>).map((r) => Number(r.doctor_id)));

  res.json(queueEntries.map((q) => {
    const candidateId = Number(q["candidate_id"]);
    let sc: any = null;

    if (activePanel?.is_mind_matter) {
      // Mind Matter: check psychometric_score or score entered on Mind Matter panel
      const psychVal = q["psychometric_score"] != null && q["psychometric_score"] !== "" ? parseFloat(String(q["psychometric_score"])) : null;
      const mmScore = allScores.find((s) => s.candidateId === candidateId && s.specialityId === null);
      if (psychVal !== null && !isNaN(psychVal)) {
        sc = { 
          id: mmScore?.id ?? candidateId, 
          score: psychVal, 
          remarks: mmScore?.remarks ?? "", 
          submittedAt: mmScore?.submittedAt?.toISOString() ?? new Date().toISOString() 
        };
      } else if (mmScore) {
        sc = { 
          id: mmScore.id, 
          score: mmScore.score, 
          remarks: mmScore.remarks, 
          submittedAt: mmScore.submittedAt.toISOString() 
        };
      }
    } else if (specialityId) {
      // Speciality Interview: single panel score entered by ANY doctor on this speciality panel
      const specScore = allScores.find(
        (s) => s.candidateId === candidateId && s.specialityId === specialityId && !mmDoctorIds.has(s.doctorId)
      );
      if (specScore) {
        sc = { 
          id: specScore.id, 
          score: specScore.score, 
          remarks: specScore.remarks, 
          doctorId: specScore.doctorId, 
          submittedAt: specScore.submittedAt.toISOString() 
        };
      }
    } else {
      const docScore = allScores.find((s) => s.candidateId === candidateId && s.doctorId === userId);
      if (docScore) {
        sc = { 
          id: docScore.id, 
          score: docScore.score, 
          remarks: docScore.remarks, 
          doctorId: docScore.doctorId, 
          submittedAt: docScore.submittedAt.toISOString() 
        };
      }
    }

    const isCompleted = sc !== null;
    const specSet = new Set<string>(candSpecsMap.get(candidateId) ?? []);
    if (q["specialization"]) {
      for (const part of String(q["specialization"]).split(",")) {
        if (part.trim()) specSet.add(part.trim());
      }
    }
    const allSpecsForCand = Array.from(specSet);
    const candDateSet = new Set<string>();
    if (!activePanel?.is_mind_matter && activePanel?.exam_date) {
      candDateSet.add(String(activePanel.exam_date));
    } else {
      for (const sp of allSpecsForCand) {
        const lower = sp.toLowerCase();
        if (lower.includes("retina") || /\bvr\b|\bmr\b/i.test(lower)) {
          candDateSet.add("07.12.2026");
        } else {
          candDateSet.add("08.12.2026");
        }
      }
      if (candDateSet.size === 0 && activePanel?.exam_date) {
        candDateSet.add(String(activePanel.exam_date));
      }
    }

    const rawMcq = q["mcq_score"] != null && q["mcq_score"] !== "" ? Number(q["mcq_score"]) : null;
    const perSpecMcq = specialityId ? specMcqMap.get(`${candidateId}:${specialityId}`) : undefined;
    const mcqScore = perSpecMcq !== undefined
      ? perSpecMcq.score
      : (rawMcq != null && !isNaN(rawMcq)
        ? rawMcq
        : (mcqAttemptMap.get(candidateId) ?? batchMcqMap.get(candidateId) ?? null));
    const panelRubric = getSpecialityRubric(activePanel?.speciality_name ?? allSpecsForCand[0] ?? null);

    return {
      id: Number(q["queue_id"] ?? candidateId),
      candidateId,
      candidateName: String(q["full_name"] ?? ""),
      candidateCode: String(q["candidate_code"] ?? ""),
      isAbsent: Boolean(q["is_absent"]),
      mcqScore,
      mcqCommonScore: perSpecMcq?.commonScore ?? null,
      mcqSpecPartScore: perSpecMcq?.specialityPartScore ?? null,
      hasSplitMcq: panelRubric.hasSplitMcq,
      mcqScoresBySpec: candMcqBySpecMap.get(candidateId) ?? {},
      mcqPartsBySpec: candMcqPartsBySpecMap.get(candidateId) ?? {},
      mcqMax: panelRubric.mcqMax,
      vivaMax: activePanel?.is_mind_matter ? 10 : panelRubric.vivaMax,
      totalMax: FELLOWSHIP_TOTAL_MAX,
      specialityId,
      specialityName: activePanel?.speciality_name ?? (allSpecsForCand.length > 0 ? allSpecsForCand.join(", ") : (activePanel?.panel_name ?? "Fellowship Specialty")),
      candidateExamDates: Array.from(candDateSet),
      email: String(q["email"] ?? "N/A"),
      phone: String(q["phone"] ?? "N/A"),
      qualification: String(q["qualification"] ?? "N/A"),
      pgQualifications: String(q["pg_qualifications"] ?? "N/A"),
      collegeName: String(q["college_name"] ?? "N/A"),
      submissionId: q["submission_id"] ? Number(q["submission_id"]) : null,
      photoUrl: q["photo_url"] ? String(q["photo_url"]) : null,
      unitName: null,
      panelName: activePanel?.panel_name ?? null,
      roomNumber: activePanel?.room_number ?? null,
      examDate: activePanel?.exam_date ?? null,
      scheduledAt: null,
      status: isCompleted ? "completed" : "pending",
      existingScore: sc,
    };
  }));
});

// Admin: get all interview scores with candidate/doctor names
router.get("/interviews/scores", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator", "exam_coordinator", "unit_coordinator"), async (req, res) => {
  const isMockMode = Boolean((req as any).isMockMode);
  const scores = await db.select().from(interviewScoresTable);
  const candidates = await db.select().from(candidatesTable).where(eq(candidatesTable.isMock, isMockMode));
  const users = await db.select().from(usersTable);
  const allSpecs = await db.select().from(specialitiesTable);
  const mmDocs = (await db.execute(sql`
    SELECT ipm.doctor_id FROM interview_panel_members ipm
    JOIN interview_panels ip ON ip.id = ipm.panel_id
    WHERE ip.is_mind_matter = TRUE
  `)).rows as Array<{ doctor_id: number }>;
  const mmDocSet = new Set(mmDocs.map((d) => Number(d.doctor_id)));
  const candMap = new Map(candidates.map((c) => [c.id, c]));
  
  // Also get batches to find total marks
  const { batchesTable } = await import("@workspace/db");
  const batches = await db.select().from(batchesTable);

  res.json(
    scores
      .filter((s) => candMap.has(s.candidateId))
      .map((s) => {
        const cand = candMap.get(s.candidateId);
        const doc = users.find((u) => u.id === s.doctorId);
        const spec = s.specialityId ? allSpecs.find((sp) => sp.id === s.specialityId) : null;
        const isMM = s.specialityId === null || s.specialityId === undefined || mmDocSet.has(s.doctorId);
        const batch = batches[0] ?? null;

        return {
          id: s.id,
          candidateId: s.candidateId,
          candidateName: cand?.fullName ?? `#${s.candidateId}`,
          candidateCode: cand?.candidateCode ?? "",
          doctorId: s.doctorId,
          doctorName: doc?.fullName ?? `#${s.doctorId}`,
          score: s.score,
          specialityId: s.specialityId,
          specialityName: isMM ? "Mind Matter" : (spec?.name ?? "Speciality Viva"),
          isMindMatter: isMM,
          totalMarks: FELLOWSHIP_TOTAL_MAX,
          remarks: s.remarks,
          submittedAt: s.submittedAt.toISOString(),
        };
      })
  );
});

// Admin: update an individual score entry
router.patch("/interviews/scores/:scoreId", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator"), async (req, res) => {
  try {
    const scoreId = Number(req.params.scoreId);
    const { score, remarks } = req.body as { score: number; remarks?: string };
    if (score == null || isNaN(score)) {
      res.status(400).json({ error: "Score is required" });
      return;
    }

    const [existingScore] = await db.select().from(interviewScoresTable).where(eq(interviewScoresTable.id, scoreId));
    if (!existingScore) {
      res.status(404).json({ error: "Score not found" });
      return;
    }

    let isMindMatter = existingScore.specialityId === null;
    let specNameForScore: string | null = null;
    if (!isMindMatter && existingScore.specialityId) {
      const [panelQuery, specRows] = await Promise.all([
        db.execute(sql`
          SELECT ip.is_mind_matter
          FROM interview_panel_members ipm
          JOIN interview_panels ip ON ip.id = ipm.panel_id
          WHERE ipm.doctor_id = ${existingScore.doctorId} AND ip.speciality_id = ${existingScore.specialityId}
          LIMIT 1
        `),
        db.select().from(specialitiesTable).where(eq(specialitiesTable.id, existingScore.specialityId)),
      ]);
      isMindMatter = Boolean((panelQuery.rows[0] as { is_mind_matter: boolean } | undefined)?.is_mind_matter);
      specNameForScore = specRows[0]?.name ?? null;
    }
    const maxScore = isMindMatter ? 10 : getVivaMaxForSpec(specNameForScore);

    if (score < 0 || score > maxScore) {
      res.status(400).json({ error: `Score must be between 0 and ${maxScore}` });
      return;
    }

    const [updated] = await db.update(interviewScoresTable)
      .set({ score, remarks: remarks ?? null, submittedAt: new Date() })
      .where(eq(interviewScoresTable.id, scoreId))
      .returning();

    if (isMindMatter) {
      await db.update(candidatesTable)
        .set({ psychometricScore: String(score) })
        .where(eq(candidatesTable.id, existingScore.candidateId));
    }

    const { recalculateCandidateStatus } = await import("./candidates");
    await recalculateCandidateStatus(existingScore.candidateId);

    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Admin: delete an individual score entry
router.delete("/interviews/scores/:scoreId", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator"), async (req, res) => {
  try {
    const scoreId = Number(req.params.scoreId);
    const [existingScore] = await db.select().from(interviewScoresTable).where(eq(interviewScoresTable.id, scoreId));
    if (!existingScore) {
      res.status(404).json({ error: "Score not found" });
      return;
    }

    await db.delete(interviewScoresTable).where(eq(interviewScoresTable.id, scoreId));

    if (existingScore.specialityId === null) {
      const remainingMm = await db.select().from(interviewScoresTable).where(
        and(eq(interviewScoresTable.candidateId, existingScore.candidateId), sql`speciality_id IS NULL`)
      );
      if (remainingMm.length === 0) {
        await db.update(candidatesTable)
          .set({ psychometricScore: null })
          .where(eq(candidatesTable.id, existingScore.candidateId));
      }
    }

    const { recalculateCandidateStatus } = await import("./candidates");
    await recalculateCandidateStatus(existingScore.candidateId);

    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Admin: get all doctor assignments (for management panel)
router.get("/interviews/doctor-assignments", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator"), async (req, res) => {
  const assigns = await db.select().from(doctorAssignmentsTable);
  const candidates = await db.select().from(candidatesTable);
  const users = await db.select().from(usersTable);
  const units = await db.select().from(unitsTable);
  const scores = await db.select().from(interviewScoresTable);

  const doctors = users.filter((u) => u.role === "doctor");

  res.json(doctors.map((d) => {
    const unit = d.unitId ? units.find((u) => u.id === d.unitId) : null;
    const myAssigns = assigns.filter((a) => a.doctorId === d.id);
    return {
      doctorId: d.id,
      doctorName: d.fullName,
      doctorEmail: d.email,
      unitId: d.unitId,
      unitName: unit?.name ?? null,
      assignments: myAssigns.map((a) => {
        const c = candidates.find((x) => x.id === a.candidateId);
        const sc = scores.find((s) => s.doctorId === d.id && s.candidateId === a.candidateId);
        return {
          id: a.id,
          candidateId: a.candidateId,
          candidateName: c?.fullName ?? "",
          candidateCode: c?.candidateCode ?? "",
          scheduledAt: a.scheduledAt?.toISOString() ?? null,
          status: sc ? "completed" : a.status,
          score: sc?.score ?? null,
        };
      }),
    };
  }));
});

// Admin: assign candidate to doctor
router.post("/interviews/assign", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator"), async (req, res) => {
  const { doctorId, candidateId, scheduledAt } = req.body as { doctorId: number; candidateId: number; scheduledAt?: string };
  if (!doctorId || !candidateId) {
    res.status(400).json({ error: "doctorId and candidateId required" });
    return;
  }
  const [d] = await db.select().from(usersTable).where(eq(usersTable.id, doctorId));
  if (!d || d.role !== "doctor") { res.status(404).json({ error: "Doctor not found" }); return; }
  const [c] = await db.select().from(candidatesTable).where(eq(candidatesTable.id, candidateId));
  if (!c) { res.status(404).json({ error: "Candidate not found" }); return; }

  // Resolve specialityId from the doctor's active panel if not provided in request body
  let specialityId = (req.body as any).specialityId;
  if (!specialityId) {
    const panelQuery = await db.execute(sql`
      SELECT ip.speciality_id
      FROM interview_panel_members ipm
      JOIN interview_panels ip ON ip.id = ipm.panel_id
      WHERE ipm.doctor_id = ${doctorId} AND ip.is_active = TRUE
      LIMIT 1
    `);
    specialityId = (panelQuery.rows[0] as { speciality_id: number | null } | undefined)?.speciality_id;
  }

  const existing = await db.select().from(doctorAssignmentsTable).where(
    and(
      eq(doctorAssignmentsTable.doctorId, doctorId),
      eq(doctorAssignmentsTable.candidateId, candidateId),
      specialityId ? eq(doctorAssignmentsTable.specialityId, specialityId) : sql`speciality_id IS NULL`
    ),
  );

  let row;
  if (existing.length > 0) {
    [row] = await db.update(doctorAssignmentsTable)
      .set({ scheduledAt: scheduledAt ? new Date(scheduledAt) : null })
      .where(eq(doctorAssignmentsTable.id, existing[0]!.id))
      .returning();
  } else {
    [row] = await db.insert(doctorAssignmentsTable).values({
      doctorId, candidateId, status: "pending", specialityId,
      scheduledAt: scheduledAt ? new Date(scheduledAt) : null,
    }).returning();
  }
  if (!row) { res.status(500).json({ error: "Failed" }); return; }
  res.json({ id: row.id, doctorId, candidateId, status: row.status, specialityId });
});

// Admin: remove candidate from doctor
router.delete("/interviews/assign/:assignmentId", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator"), async (req, res) => {
  const id = Number(req.params["assignmentId"]);
  await db.delete(doctorAssignmentsTable).where(eq(doctorAssignmentsTable.id, id));
  res.json({ success: true });
});

// Doctor / Super Admin: submit consensus panel score
router.post("/interviews/scores", requireAuth, requireRole("doctor", "super_admin"), async (req, res) => {
  const userId = req.user!.userId;
  const userRole = req.user!.role;
  const isMockMode = Boolean((req as any).isMockMode);
  const { candidateId, score, remarks, panelId: bodyPanelId, specialityId: bodySpecId } = req.body as {
    candidateId: number;
    score: number;
    remarks?: string;
    panelId?: number;
    specialityId?: number;
  };
  if (!candidateId || score == null) { res.status(400).json({ error: "Missing fields" }); return; }

  const [candCheck] = await db.select({ isAbsent: candidatesTable.isAbsent, fullName: candidatesTable.fullName }).from(candidatesTable).where(eq(candidatesTable.id, candidateId));
  if (candCheck?.isAbsent) {
    return res.status(400).json({ error: `${candCheck.fullName} is marked Absent. Super Admin must restore candidate to Present before entering marks.` });
  }

  // 1. Identify active panel(s) for this doctor (or all active panels for super_admin)
  const panelQuery = userRole === "doctor"
    ? await db.execute(sql`
        SELECT ip.speciality_id, ip.id as panel_id, ip.is_mind_matter, ipm.marks_entry_enabled
        FROM interview_panel_members ipm
        JOIN interview_panels ip ON ip.id = ipm.panel_id
        WHERE ipm.doctor_id = ${userId} AND ip.is_active = TRUE AND ip.is_mock = ${isMockMode}
        ORDER BY ip.is_mind_matter DESC, ip.id ASC
      `)
    : await db.execute(sql`
        SELECT ip.speciality_id, ip.id as panel_id, ip.is_mind_matter, TRUE as marks_entry_enabled
        FROM interview_panels ip
        WHERE ip.is_active = TRUE AND ip.is_mock = ${isMockMode}
        ORDER BY ip.is_mind_matter DESC, ip.id ASC
      `);
  const activePanels = panelQuery.rows as Array<{ speciality_id: number | null; panel_id: number; is_mind_matter: boolean; marks_entry_enabled: boolean }>;
  const activePanel = (bodyPanelId ? activePanels.find((p) => Number(p.panel_id) === Number(bodyPanelId)) : undefined)
    ?? (bodySpecId !== undefined ? activePanels.find((p) => Number(p.speciality_id) === Number(bodySpecId)) : undefined)
    ?? activePanels[0];
  if (!activePanel) {
    return res.status(403).json({ error: "Access denied. No active interview panel selected." });
  }
  const specialityId = activePanel.speciality_id;
  const panelId = activePanel.panel_id;

  // 2. STRICT ACCESS CONTROL: Doctor must have marks_entry_enabled = TRUE (super_admin bypasses)
  if (userRole !== "super_admin" && !activePanel.marks_entry_enabled) {
    return res.status(403).json({
      error: "Access denied. You do not have marks entry enabled for this panel."
    });
  }

  // 3. Validate score ceiling:
  //    Mind Matter panel max is 10. Regular specialty panel max is 60 or 75 depending on speciality rubric.
  let activeSpecName: string | null = null;
  if (!activePanel.is_mind_matter && specialityId) {
    const [spRow] = await db.select().from(specialitiesTable).where(eq(specialitiesTable.id, specialityId));
    activeSpecName = spRow?.name ?? null;
  }
  const maxScore = activePanel.is_mind_matter ? 10 : getVivaMaxForSpec(activeSpecName);
  if (score < 0 || score > maxScore) {
    return res.status(400).json({ error: `Score must be between 0 and ${maxScore} marks.` });
  }

  // Look for any existing panel score for this candidate + speciality (or Mind Matter)
  const existing = await db.select().from(interviewScoresTable).where(
    and(
      eq(interviewScoresTable.candidateId, candidateId),
      specialityId
        ? eq(interviewScoresTable.specialityId, specialityId)
        : sql`speciality_id IS NULL`
    ),
  );
  let row;
  const now = new Date();
  if (existing.length > 0) {
    [row] = await db.update(interviewScoresTable).set({ 
      score, 
      remarks: remarks ?? null, 
      doctorId: userId, 
      submittedAt: now,
      lastModifiedBy: userId,
      lastModifiedAt: now
    })
      .where(eq(interviewScoresTable.id, existing[0]!.id)).returning();
  } else {
    [row] = await db.insert(interviewScoresTable).values({ 
      candidateId, 
      doctorId: userId, 
      specialityId, 
      score, 
      remarks: remarks ?? null,
      enteredBy: userId,
      enteredAt: now,
      lastModifiedBy: userId,
      lastModifiedAt: now,
      submittedAt: now,
    }).returning();
  }

  // Update candidatesTable.psychometricScore if this is a Mind Matter panel score
  if (activePanel.is_mind_matter) {
    await db.update(candidatesTable).set({ psychometricScore: String(score) })
      .where(eq(candidatesTable.id, candidateId));
  }
  if (!row) { res.status(500).json({ error: "Failed to submit score" }); return; }

  // Update applicationsTable status & panel queue to completed/done
  if (specialityId) {
    await db.update(applicationsTable).set({ status: "completed" })
      .where(and(
        eq(applicationsTable.candidateId, candidateId),
        eq(applicationsTable.specialityId, specialityId)
      ));
  }
  if (panelId) {
    await db.execute(sql`
      UPDATE panel_queue SET status = 'done'
      WHERE panel_id = ${panelId} AND candidate_id = ${candidateId}
    `);
  }

  // Multi-specialty completion matrix check (Viva scores only; Mind Matter alone does not mark Viva completed)
  const [cand] = await db.select().from(candidatesTable).where(eq(candidatesTable.id, candidateId));
  if (cand) {
    if (cand.status !== "allocated" && cand.status !== "waitlisted" && cand.status !== "rejected") {
      const apps = await db.select().from(applicationsTable).where(eq(applicationsTable.candidateId, candidateId));
      const scores = await db.select().from(interviewScoresTable).where(eq(interviewScoresTable.candidateId, candidateId));
      const mmDocs = (await db.execute(sql`
        SELECT ipm.doctor_id FROM interview_panel_members ipm
        JOIN interview_panels ip ON ip.id = ipm.panel_id
        WHERE ip.is_mind_matter = TRUE
      `)).rows as Array<{ doctor_id: number }>;
      const mmDocSet = new Set(mmDocs.map((d) => Number(d.doctor_id)));
      const vivaOnlyScores = scores.filter((s) => s.specialityId !== null && !mmDocSet.has(s.doctorId));

      let allSpecialtiesCompleted = apps.length > 0;
      for (const app of apps) {
        const hasScore = vivaOnlyScores.some(s => s.specialityId === app.specialityId);
        if (!hasScore) {
          allSpecialtiesCompleted = false;
          if (app.status === "completed") {
            await db.update(applicationsTable).set({ status: "approved" }).where(eq(applicationsTable.id, app.id));
          }
        } else {
          if (app.status !== "completed") {
            await db.update(applicationsTable).set({ status: "completed" }).where(eq(applicationsTable.id, app.id));
          }
        }
      }

      if (allSpecialtiesCompleted) {
        await db.update(candidatesTable).set({ status: "interview_completed" }).where(eq(candidatesTable.id, candidateId));
      } else {
        if (cand.status === "interview_completed") {
          await db.update(candidatesTable).set({ status: "approved" }).where(eq(candidatesTable.id, candidateId));
        }
      }
    }
  }

  // Audit Log the grade entry
  try {
    const ipAddress = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "127.0.0.1").split(",")[0]!.trim();
    const [doc] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
    const [spec] = specialityId ? await db.select().from(specialitiesTable).where(eq(specialitiesTable.id, specialityId)) : [null];
    const specName = spec?.name ?? "General";
    await db.insert(auditLogsTable).values({
      userId,
      userEmail: req.user!.email,
      action: "MARK_ENTRY",
      details: `Doctor ${doc?.fullName || userId} submitted Specialty ${specName} Viva score: ${score} for candidate ${cand?.fullName || candidateId}`,
      ipAddress,
    });
  } catch (err) {
    console.error("Failed to insert score audit log:", err);
  }

  // Update doctor assignments strictly for this specialization
  await db.update(doctorAssignmentsTable).set({ status: "completed" })
    .where(and(
      eq(doctorAssignmentsTable.doctorId, userId),
      eq(doctorAssignmentsTable.candidateId, candidateId),
      specialityId ? eq(doctorAssignmentsTable.specialityId, specialityId) : sql`speciality_id IS NULL`
    ));

  // Release status for the grading doctor
  await db.execute(sql`
    UPDATE doctor_panel_status SET is_engaged = FALSE, current_candidate_id = NULL, updated_at = NOW()
    WHERE doctor_id = ${userId}
  `);

  // 3. Panel completion check: ALL marks_entry_enabled doctors must score before advancing queue.
  //    Doctors without marks_entry_enabled are observers — they do not block progress.
  const allMembersForRelease = (await db.execute(sql`
    SELECT doctor_id FROM interview_panel_members WHERE panel_id = ${panelId}
  `)).rows as Array<{ doctor_id: number }>;

  const enabledMembers = (await db.execute(sql`
    SELECT doctor_id FROM interview_panel_members
    WHERE panel_id = ${panelId} AND marks_entry_enabled = TRUE
  `)).rows as Array<{ doctor_id: number }>;

  const scoresOnSpec = await db.select().from(interviewScoresTable).where(
    and(
      eq(interviewScoresTable.candidateId, candidateId),
      specialityId ? eq(interviewScoresTable.specialityId, specialityId) : sql`speciality_id IS NULL`
    )
  );

  // Which enabled doctors have submitted a score for this candidate?
  const enabledDoctorIds = new Set(enabledMembers.map(m => m.doctor_id));
  const enabledScores = scoresOnSpec.filter(s => enabledDoctorIds.has(s.doctorId));

  // All enabled doctors scored → advance the queue
  const allEnabledScored = enabledMembers.length > 0 && enabledScores.length >= enabledMembers.length;

  if (allEnabledScored) {
    await db.execute(sql`
      UPDATE panel_queue SET status = 'done'
      WHERE panel_id = ${panelId} AND candidate_id = ${candidateId}
    `);

    // Release engagement status for ALL members on this panel
    for (const m of allMembersForRelease) {
      await db.execute(sql`
        UPDATE doctor_panel_status SET is_engaged = FALSE, current_candidate_id = NULL, updated_at = NOW()
        WHERE doctor_id = ${m.doctor_id}
      `);
    }

    // Automatically summon the next waiting candidate in queue
    const [nextWaiting] = (await db.execute(sql`
      SELECT candidate_id FROM panel_queue
      WHERE panel_id = ${panelId} AND status = 'waiting'
      ORDER BY queue_position ASC, created_at ASC
      LIMIT 1
    `)).rows as Array<Record<string, unknown>>;

    if (nextWaiting) {
      const nextId = Number(nextWaiting["candidate_id"]);
      await db.execute(sql`
        UPDATE panel_queue SET status = 'in_progress', called_at = NOW()
        WHERE panel_id = ${panelId} AND candidate_id = ${nextId}
      `);
      for (const m of allMembersForRelease) {
        await db.execute(sql`
          INSERT INTO doctor_panel_status (doctor_id, is_engaged, engaged_since, current_candidate_id, updated_at)
          VALUES (${m.doctor_id}, TRUE, NOW(), ${nextId}, NOW())
          ON CONFLICT (doctor_id) DO UPDATE
            SET is_engaged = TRUE, engaged_since = NOW(), current_candidate_id = ${nextId}, updated_at = NOW()
        `);
      }
    }
  }

  res.json({ id: row.id, candidateId: row.candidateId, doctorId: row.doctorId, score: row.score, remarks: row.remarks, submittedAt: row.submittedAt.toISOString() });
});

// Helper style constants for Excel sheets
const HEADER_FONT  = { bold: true, color: { rgb: "FFFFFF" }, sz: 11, name: "Calibri" };
const HEADER_ALIGN = { horizontal: "center", vertical: "center", wrapText: false };
const ROW_EVEN     = { patternType: "solid", fgColor: { rgb: "E8F0FE" } };
const ROW_ODD      = { patternType: "solid", fgColor: { rgb: "FFFFFF" } };
const BODY_FONT    = { sz: 10, name: "Calibri" };
const BODY_ALIGN   = { horizontal: "left", vertical: "center", wrapText: false };
const THIN_BORDER  = {
  top:    { style: "thin", color: { rgb: "C5D3E8" } },
  bottom: { style: "thin", color: { rgb: "C5D3E8" } },
  left:   { style: "thin", color: { rgb: "C5D3E8" } },
  right:  { style: "thin", color: { rgb: "C5D3E8" } },
};

function buildStyledSheet(rows: Record<string, any>[], headerColorHex: string = "0B4A8F"): XLSX.WorkSheet {
  if (rows.length === 0) {
    const ws = XLSX.utils.json_to_sheet([]);
    return ws;
  }

  const headers = Object.keys(rows[0]);
  const numCols = headers.length;
  const numRows = rows.length;

  const wsData: any[][] = [headers, ...rows.map(r => headers.map(h => r[h] ?? ""))];
  const ws: XLSX.WorkSheet = XLSX.utils.aoa_to_sheet(wsData);

  for (let R = 0; R <= numRows; R++) {
    for (let C = 0; C < numCols; C++) {
      const addr = XLSX.utils.encode_cell({ r: R, c: C });
      if (!ws[addr]) continue;
      const cell = ws[addr];

      if (R === 0) {
        cell.s = {
          fill:      { patternType: "solid", fgColor: { rgb: headerColorHex } },
          font:      HEADER_FONT,
          alignment: HEADER_ALIGN,
          border:    THIN_BORDER,
        };
      } else {
        cell.s = {
          fill:      R % 2 === 0 ? ROW_ODD : ROW_EVEN,
          font:      BODY_FONT,
          alignment: BODY_ALIGN,
          border:    THIN_BORDER,
        };
      }
    }
  }

  ws["!cols"] = headers.map((h) => {
    let maxLen = h.length;
    for (const row of rows) {
      const v = row[h];
      if (v != null) maxLen = Math.max(maxLen, String(v).length);
    }
    return { wch: Math.min(maxLen + 4, 50) };
  });

  ws["!freeze"] = { xSplit: 0, ySplit: 1, topLeftCell: "A2", activePane: "bottomLeft", state: "frozen" };
  ws["!autofilter"] = {
    ref: XLSX.utils.encode_range({ s: { c: 0, r: 0 }, e: { c: numCols - 1, r: numRows } }),
  };
  ws["!rows"] = [{ hpt: 22 }, ...Array(numRows).fill({ hpt: 18 })];

  return ws;
}

function resolveMatchingSpec(allSpecs: any[], specId?: number | null, fallbackName?: string | null) {
  if (specId) {
    const found = allSpecs.find((s) => s.id === specId);
    if (found) return found;
  }
  if (!fallbackName) return null;
  const norm = String(fallbackName).toLowerCase().replace(/[^a-z0-9]/g, "");
  const exact = allSpecs.find((s) => s.name.toLowerCase().replace(/[^a-z0-9]/g, "") === norm);
  if (exact) return exact;
  if (norm.includes("iol") || norm.includes("cataract")) {
    return allSpecs.find((s) => {
      const sn = s.name.toLowerCase();
      return sn.includes("iol") || sn.includes("cataract");
    }) ?? null;
  }
  if (norm.includes("oculo") || norm.includes("orbit")) {
    return allSpecs.find((s) => s.name.toLowerCase().includes("oculo")) ?? null;
  }
  if (norm.includes("pediatric") || norm.includes("paediatric")) {
    return allSpecs.find((s) => s.name.toLowerCase().includes("pediatric") || s.name.toLowerCase().includes("paediatric")) ?? null;
  }
  if (norm.includes("phaco")) {
    return allSpecs.find((s) => s.name.toLowerCase().includes("phaco")) ?? null;
  }
  if (norm.includes("vitreo")) {
    return allSpecs.find((s) => s.name.toLowerCase().includes("vitreo")) ?? null;
  }
  if (norm.includes("medicalretina")) {
    return allSpecs.find((s) => s.name.toLowerCase().includes("medical retina")) ?? null;
  }
  return allSpecs.find((s) => {
    const sn = s.name.toLowerCase().replace(/[^a-z0-9]/g, "");
    return sn.includes(norm) || norm.includes(sn);
  }) ?? null;
}

// Doctor: download my scoring Excel evaluations list
router.get("/interviews/my-scores/export", requireAuth, requireRole("doctor"), async (req, res) => {
  try {
    const userId = req.user!.userId;
    
    const scores = await db.select().from(interviewScoresTable).where(eq(interviewScoresTable.doctorId, userId));
    const candidates = await db.select().from(candidatesTable);
    const submissions = await db.select().from(applicationSubmissionsTable);
    const specs = await db.select().from(specialitiesTable);
    
    const rows = scores.map((s) => {
      const c = candidates.find((x) => x.id === s.candidateId);
      const sub = c ? submissions.find((sub) => sub.email.toLowerCase() === c.email.toLowerCase()) : null;
      const spec = s.specialityId ? specs.find((sp) => sp.id === s.specialityId) : null;
      
      return {
        "Candidate Code": c?.candidateCode ?? "N/A",
        "Candidate Name": c?.fullName ?? "N/A",
        "Email": c?.email ?? "N/A",
        "Phone": c?.phone ?? "N/A",
        "MBBS College": sub?.medicalCollege ?? "N/A",
        "UG Qualification": c?.qualification ?? "N/A",
        "PG Qualification": sub?.pgQualifications ?? "N/A",
        "Specialization": spec?.name ?? "General",
        "VIVA Score": s.score,
        "VIVA Max": spec ? getVivaMaxForSpec(spec.name) : 10,
        "Remarks": s.remarks ?? "—",
        "Evaluation Date": s.submittedAt ? s.submittedAt.toLocaleDateString("en-IN") : "N/A"
      };
    });

    const wb = XLSX.utils.book_new();
    const ws = buildStyledSheet(rows, "2563EB");
    XLSX.utils.book_append_sheet(wb, ws, "My Evaluations");
    
    const buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx", cellStyles: true });
    res.setHeader("Content-Disposition", `attachment; filename="Doctor_Evaluations_${new Date().toISOString().split("T")[0]}.xlsx"`);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({ error: error.message || "Failed to export evaluations" });
  }
});

// Admin: download central coordinator master scores sheets
router.get("/interviews/scores/export", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator", "exam_coordinator", "unit_coordinator"), async (req, res) => {
  try {
    const specId = req.query["specialityId"] && req.query["specialityId"] !== "all" ? Number(req.query["specialityId"]) : undefined;
    const segmentFilter = typeof req.query["segment"] === "string" ? req.query["segment"] : "all";
    const statusFilter = typeof req.query["status"] === "string" ? req.query["status"] : "all";
    const searchFilter = typeof req.query["search"] === "string" ? req.query["search"].trim().toLowerCase() : "";

    const rawCandidates = await db.select().from(candidatesTable).where(eq(candidatesTable.isMock, Boolean((req as any).isMockMode)));
    const candidates = rawCandidates.filter((c) => c.status !== "rejected");
    const allSpecs = await db.select().from(specialitiesTable);
    const allSubmissions = await db.select().from(applicationSubmissionsTable);
    const allBatchCand = await db.select().from(batchCandidatesTable);
    const allScores = await db.select().from(interviewScoresTable);
    const allDoctors = await db.select().from(usersTable).where(eq(usersTable.role, "doctor"));
    const allApps = await db.select().from(applicationsTable);
    const allPrefs = await db.select().from(candidatePreferencesTable);
    const allAttempts = await db.select().from(examAttemptsTable);
    const allExams = await db.select().from(examsTable);
    const allOverrides = await db.select().from(vivaScoreOverridesTable);
    const allMcqScores = await db.select().from(candidateMcqScoresTable);
    const specMcqScoreMap = new Map<string, { score: number; commonScore: number | null; specialityPartScore: number | null }>();
    for (const r of allMcqScores) {
      specMcqScoreMap.set(`${r.candidateId}:${r.specialityId}`, {
        score: Number(r.score),
        commonScore: r.commonScore != null ? Number(r.commonScore) : null,
        specialityPartScore: r.specialityPartScore != null ? Number(r.specialityPartScore) : null,
      });
    }
    const examsMap = new Map(allExams.map((e) => [e.id, e]));
    const panelQuery = await db.execute(sql`
      SELECT ip.id, ip.name, ip.room_number, ip.speciality_id, ip.is_mind_matter, ipm.doctor_id
      FROM interview_panels ip
      LEFT JOIN interview_panel_members ipm ON ip.id = ipm.panel_id
    `);
    const allPanels = panelQuery.rows as Array<Record<string, any>>;

    const isMindMatterScore = (s: { doctorId: number; specialityId: number | null }) => {
      if (s.specialityId === null || s.specialityId === undefined) return true;
      return allPanels.some(p =>
        p.speciality_id === s.specialityId &&
        p.doctor_id === s.doctorId &&
        p.is_mind_matter === true
      );
    };

    const rawRows: any[] = [];
    for (const c of candidates) {
      const candEmail = (c.email || "").toLowerCase().trim();
      const sub =
        allSubmissions.find((s) => s.candidateId === c.id) ??
        allSubmissions.find((s) => (s.email || "").toLowerCase().trim() === candEmail);
      const candidateApps = allApps.filter(app => app.candidateId === c.id);
      const candidatePrefs = allPrefs.filter(p => p.candidateId === c.id).sort((a, b) => a.preferenceOrder - b.preferenceOrder);

      const seenSpecKeys = new Set<string>();
      let candidateSpecs: any[] = [];
      const pushSpec = (spObj: any, fallbackName?: string) => {
        const sp = spObj ? spObj : resolveMatchingSpec(allSpecs, undefined, fallbackName);
        const resolvedName = sp?.name ?? fallbackName ?? "General";
        const key = sp?.id ? `id:${sp.id}` : `name:${resolvedName.toLowerCase().trim()}`;
        if (seenSpecKeys.has(key)) return;
        seenSpecKeys.add(key);
        candidateSpecs.push(sp ?? { id: null, name: resolvedName, code: "GEN" });
      };

      for (const p of candidatePrefs) {
        const sp = resolveMatchingSpec(allSpecs, p.specialityId);
        if (sp) pushSpec(sp);
      }
      for (const app of candidateApps) {
        const sp = resolveMatchingSpec(allSpecs, app.specialityId);
        if (sp) pushSpec(sp);
      }
      if (candidateSpecs.length === 0 && sub?.specialization) {
        for (const pn of parseSpecializationString(sub.specialization)) {
          pushSpec(null, pn);
        }
      }
      if (candidateSpecs.length === 0) {
        candidateSpecs = [{ id: null, name: "General", code: "GEN" }];
      }

      if (specId !== undefined && Number.isFinite(specId)) {
        const targetSpec = allSpecs.find((s) => s.id === specId);
        candidateSpecs = candidateSpecs.filter((sp) =>
          sp.id === specId ||
          (targetSpec && sp.name?.toLowerCase().trim() === targetSpec.name.toLowerCase().trim())
        );
      }

      if (candidateSpecs.length === 0) continue;

      const candAttempts = allAttempts.filter(a => a.candidateId === c.id && a.submittedAt != null);
      const mcqAtts = candAttempts.filter(a => examsMap.get(a.examId)?.kind === "mcq" && a.score != null);
      const psyAtts = candAttempts.filter(a => examsMap.get(a.examId)?.kind?.startsWith("psychometric") && a.score != null);
      const candidateBatchCands = allBatchCand.filter((bc) => bc.candidateId === c.id);
      const bcRow = candidateBatchCands[0];

      const fallbackMcqScore = c.mcqScore != null && c.mcqScore !== ""
        ? Number(c.mcqScore)
        : mcqAtts.length > 0
          ? mcqAtts.reduce((sum, a) => sum + (a.score ?? 0), 0) / mcqAtts.length
          : (bcRow?.mcqScore ?? null);

      const allCandScores = allScores
        .filter(s => s.candidateId === c.id)
        .sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
      const mmScores = allCandScores.filter(s => isMindMatterScore(s));

      const psychometricScore = mmScores.length > 0
        ? mmScores[0]!.score
        : (c.psychometricScore != null && c.psychometricScore !== ""
          ? Number(c.psychometricScore)
          : (psyAtts.length > 0 && psyAtts[0]!.score != null ? psyAtts[0]!.score : (bcRow?.psychometricScore ?? null)));

      for (const spec of candidateSpecs) {
        const rubric = getSpecialityRubric(spec.name);
        const perSpecMcq = spec.id ? specMcqScoreMap.get(`${c.id}:${spec.id}`) : undefined;
        const mcqScore = perSpecMcq !== undefined ? perSpecMcq.score : fallbackMcqScore;
        const mcqCommon = perSpecMcq?.commonScore ?? (rubric.mcqMax === 25 ? mcqScore : null);
        const mcqSpecPart = perSpecMcq?.specialityPartScore ?? null;
        // Strict specialityId matching: never leak Viva scores from another speciality when spec.id is null
        const vivaScores = spec.id
          ? allCandScores.filter(s => !isMindMatterScore(s) && s.specialityId === spec.id)
          : [];
        const override = spec.id ? allOverrides.find(o => o.candidateId === c.id && o.specialityId === spec.id) : undefined;
        const consensusViva = override
          ? override.overrideScore
          : (vivaScores.length > 0 ? vivaScores[0]!.score : null);

        const totalScore = (mcqScore != null || consensusViva != null || psychometricScore != null)
          ? (mcqScore ?? 0) + (consensusViva ?? 0) + (psychometricScore ?? 0)
          : null;

        const specLower = String(spec.name || "").toLowerCase();
        const rowSegment = (specLower.includes("retina") || specLower.includes("vitreo")) ? "Retina" : "Anterior";
        if (segmentFilter !== "all" && rowSegment !== segmentFilter) continue;
        if (statusFilter === "scored" && totalScore === null) continue;
        if (statusFilter === "pending" && consensusViva !== null && mcqScore !== null) continue;
        if (searchFilter) {
          const matchesSearch =
            (c.fullName || "").toLowerCase().includes(searchFilter) ||
            (c.candidateCode || "").toLowerCase().includes(searchFilter) ||
            specLower.includes(searchFilter) ||
            (c.email || "").toLowerCase().includes(searchFilter);
          if (!matchesSearch) continue;
        }

        const appForSpec = spec.id ? allApps.find(app => app.candidateId === c.id && app.specialityId === spec.id) : undefined;
        const prefForSpec = spec.id ? candidatePrefs.find(p => p.specialityId === spec.id) : undefined;
        const status = c.isAbsent ? "ABSENT" : (appForSpec?.status ?? c.status);

        const panel = allPanels.find(p => {
          const pSpecId = p["speciality_id"] !== undefined ? p["speciality_id"] : p["specialityId"];
          return pSpecId != null && spec.id != null && Number(pSpecId) === spec.id;
        });
        const panelName = panel ? `${panel["name"]} (Room ${panel["room_number"] || panel["roomNumber"]})` : "General";

        const vivaEvaluators = [...new Set(vivaScores.map(s => allDoctors.find(d => d.id === s.doctorId)?.fullName).filter(Boolean))].join(", ") || "Pending";
        const mmEvaluator = mmScores[0] ? (allDoctors.find(d => d.id === mmScores[0]!.doctorId)?.fullName || "Mind Matter Panel") : "Pending";

        rawRows.push({
          "Candidate Name": c.fullName,
          "Candidate Code": c.candidateCode,
          "Email": c.email || "—",
          "Phone": c.phone || "—",
          "Specialty": spec.name,
          "Preference #": prefForSpec?.preferenceOrder ?? "—",
          "Common MCQ (/25)": c.isAbsent ? "ABSENT" : (mcqCommon != null ? Number(mcqCommon.toFixed(1)) : "—"),
          "Spec MCQ (/15)": c.isAbsent ? "ABSENT" : (rubric.hasSplitMcq ? (mcqSpecPart != null ? Number(mcqSpecPart.toFixed(1)) : "—") : "—"),
          "MCQ Score": c.isAbsent ? "ABSENT" : (mcqScore != null ? Number(mcqScore.toFixed(1)) : "—"),
          "MCQ Max": rubric.mcqMax,
          "Doctor Viva": c.isAbsent ? "ABSENT" : (consensusViva != null ? Number(consensusViva.toFixed(1)) : "Pending"),
          "Viva Max": rubric.vivaMax,
          "Mind Matter (/10)": c.isAbsent ? "ABSENT" : (psychometricScore != null ? Number(psychometricScore.toFixed(1)) : "—"),
          "Total (/110)": c.isAbsent ? null : (totalScore != null ? Number(totalScore.toFixed(2)) : null),
          "Rank": c.isAbsent ? "ABSENT" : 0,
          "Status": status,
          "Panel": panelName,
          "Speciality Panel Doctor": vivaEvaluators,
          "Mind Matter Evaluator": mmEvaluator,
          __isAbsent: Boolean(c.isAbsent),
        });
      }
    }

    // Sort stably: present with non-null Total first, descending order, absent at bottom
    rawRows.sort((a, b) => {
      if (a.__isAbsent !== b.__isAbsent) return a.__isAbsent ? 1 : -1;
      if (a["Total (/110)"] === null && b["Total (/110)"] === null) {
        return String(a["Candidate Name"]).localeCompare(String(b["Candidate Name"]));
      }
      if (a["Total (/110)"] === null) return 1;
      if (b["Total (/110)"] === null) return -1;
      const diff = b["Total (/110)"] - a["Total (/110)"];
      return diff !== 0 ? diff : String(a["Candidate Name"]).localeCompare(String(b["Candidate Name"]));
    });

    // Populate the Rank column
    let rank = 1;
    for (let i = 0; i < rawRows.length; i++) {
      const isAbs = Boolean(rawRows[i].__isAbsent);
      delete rawRows[i].__isAbsent;
      if (isAbs) {
        rawRows[i]["Rank"] = "ABSENT";
      } else if (rawRows[i]["Total (/110)"] !== null) {
        rawRows[i]["Rank"] = rank++;
      } else {
        rawRows[i]["Rank"] = "—";
      }
    }

    const activeSpecObj = specId !== undefined ? allSpecs.find(s => s.id === specId) : undefined;
    const activeRubric = activeSpecObj ? getSpecialityRubric(activeSpecObj.name) : null;

    const finalRows = rawRows.map(row => {
      const base: Record<string, any> = {
        "Candidate Name": row["Candidate Name"],
        "Candidate Code": row["Candidate Code"],
        "Email": row["Email"],
        "Phone": row["Phone"],
        "Specialty": row["Specialty"],
        "Preference #": row["Preference #"],
      };
      if (activeRubric?.hasSplitMcq) {
        base["Common MCQ (/25)"] = row["Common MCQ (/25)"];
        base["Spec MCQ (/15)"] = row["Spec MCQ (/15)"];
        base["Doctor Viva (/60)"] = row["Doctor Viva"];
      } else if (activeRubric) {
        base[`MCQ (/${activeRubric.mcqMax})`] = row["MCQ Score"];
        base[`Doctor Viva (/${activeRubric.vivaMax})`] = row["Doctor Viva"];
      } else {
        base["Common MCQ (/25)"] = row["Common MCQ (/25)"];
        base["Spec MCQ (/15)"] = row["Spec MCQ (/15)"];
        base["MCQ Score"] = row["MCQ Score"];
        base["MCQ Max"] = row["MCQ Max"];
        base["Doctor Viva"] = row["Doctor Viva"];
        base["Viva Max"] = row["Viva Max"];
      }
      base["Mind Matter (/10)"] = row["Mind Matter (/10)"];
      base["Total (/110)"] = row["Total (/110)"] !== null ? Number(row["Total (/110)"].toFixed(2)) : "—";
      base["Rank"] = row["Rank"];
      base["Status"] = row["Status"];
      base["Panel"] = row["Panel"];
      base["Speciality Panel Doctor"] = row["Speciality Panel Doctor"];
      base["Mind Matter Evaluator"] = row["Mind Matter Evaluator"];
      return base;
    });

    const wb = XLSX.utils.book_new();
    const sheetTitle = activeSpecObj?.name || "Central Marksheet";
    const exportHeaders = finalRows[0] ? Object.keys(finalRows[0]) : [
      "Candidate Name", "Candidate Code", "Email", "Phone", "Specialty", "Preference #",
      "Common MCQ (/25)", "Spec MCQ (/15)", "MCQ Score", "MCQ Max", "Doctor Viva", "Viva Max", "Mind Matter (/10)", "Total (/110)",
      "Rank", "Status", "Panel", "Speciality Panel Doctor", "Mind Matter Evaluator"
    ];
    const ws = finalRows.length > 0
      ? buildStyledSheet(finalRows, "0B4A8F")
      : XLSX.utils.json_to_sheet([], { header: exportHeaders });
    XLSX.utils.book_append_sheet(wb, ws, sheetTitle.substring(0, 31));

    const buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx", cellStyles: true });
    const today = new Date().toISOString().split("T")[0];
    res.setHeader("Content-Disposition", `attachment; filename="Central_Coordinator_Marksheet_${today}.xlsx"`);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({ error: error.message || "Failed to export marksheet" });
  }
});

// Admin: Specialty-wise marks breakdown export (3-sheet workbook)
router.get("/interviews/scores/specialty-export", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator", "exam_coordinator", "unit_coordinator"), async (req, res) => {
  try {
    const candidates = await db.select().from(candidatesTable).where(eq(candidatesTable.isMock, Boolean((req as any).isMockMode)));
    const allSpecs = await db.select().from(specialitiesTable);
    const allScores = await db.select().from(interviewScoresTable);
    const allDoctors = await db.select().from(usersTable).where(eq(usersTable.role, "doctor" as any));
    const allApps = await db.select().from(applicationsTable);
    const allBatchCand = await db.select().from(batchCandidatesTable);
    const allAttempts = await db.select().from(examAttemptsTable);
    const allExams = await db.select().from(examsTable);
    const allOverrides = await db.select().from(vivaScoreOverridesTable);
    const allMcqScores = await db.select().from(candidateMcqScoresTable);
    const specMcqScoreMap = new Map<string, { score: number; commonScore: number | null; specialityPartScore: number | null }>();
    for (const r of allMcqScores) {
      specMcqScoreMap.set(`${r.candidateId}:${r.specialityId}`, {
        score: Number(r.score),
        commonScore: r.commonScore != null ? Number(r.commonScore) : null,
        specialityPartScore: r.specialityPartScore != null ? Number(r.specialityPartScore) : null,
      });
    }
    const examsMap = new Map(allExams.map((e) => [e.id, e]));

    const allPrefs = await db.select().from(candidatePreferencesTable);
    const allSubmissions = await db.select().from(applicationSubmissionsTable);

    const panelQuery = await db.execute(sql`
      SELECT ip.id, ip.name, ip.room_number, ip.speciality_id, ip.is_mind_matter, ipm.doctor_id
      FROM interview_panels ip
      LEFT JOIN interview_panel_members ipm ON ip.id = ipm.panel_id
    `);
    const allPanels = panelQuery.rows as Array<Record<string, any>>;

    const isMindMatterScore = (s: { doctorId: number; specialityId: number | null }) => {
      if (s.specialityId === null || s.specialityId === undefined) return true;
      return allPanels.some(p => 
        p.speciality_id === s.specialityId && 
        p.doctor_id === s.doctorId && 
        p.is_mind_matter === true
      );
    };

    const addAutoFilter = (ws: XLSX.WorkSheet) => {
      if (!ws["!ref"]) return;
      try {
        const range = XLSX.utils.decode_range(ws["!ref"]);
        ws["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { c: 0, r: 0 }, e: { c: range.e.c, r: range.e.r } }) };
      } catch {}
    };

    const getMcqScore = (c: typeof candidates[0], specId?: number): number | null => {
      if (specId) {
        const perSpec = specMcqScoreMap.get(`${c.id}:${specId}`);
        if (perSpec !== undefined) return perSpec.score;
      }
      if (c.mcqScore != null && c.mcqScore !== "") return Number(c.mcqScore);
      const mcqAtts = allAttempts.filter(a => a.candidateId === c.id && a.submittedAt != null && examsMap.get(a.examId)?.kind === "mcq" && a.score != null);
      if (mcqAtts.length > 0) return mcqAtts.reduce((s, a) => s + (a.score ?? 0), 0) / mcqAtts.length;
      const bc = allBatchCand.find(b => b.candidateId === c.id && b.mcqScore != null);
      return bc?.mcqScore ?? null;
    };

    const getMindMatterScore = (c: typeof candidates[0]): number | null => {
      // Mind Matter is entered ONCE per applicant (specialityId IS NULL or MM panel doctor) — NEVER filter by spec.id
      const candMmScores = allScores
        .filter(s => s.candidateId === c.id && isMindMatterScore(s))
        .sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
      if (candMmScores.length > 0) return candMmScores[0]!.score;
      if (c.psychometricScore != null && c.psychometricScore !== "") return Number(c.psychometricScore);
      const psyAtts = allAttempts.filter(a => a.candidateId === c.id && a.submittedAt != null && examsMap.get(a.examId)?.kind?.startsWith("psychometric") && a.score != null);
      if (psyAtts.length > 0) return psyAtts[0]!.score ?? null;
      const bc = allBatchCand.find(b => b.candidateId === c.id && b.psychometricScore != null);
      return bc?.psychometricScore ?? null;
    };

    const getSpecViva = (candidateId: number, specId: number): number | null => {
      const ov = allOverrides.find(o => o.candidateId === candidateId && o.specialityId === specId);
      if (ov) return ov.overrideScore;
      const vs = allScores
        .filter(s => s.candidateId === candidateId && s.specialityId === specId && !isMindMatterScore(s))
        .sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
      return vs.length > 0 ? vs[0]!.score : null;
    };

    // ── SHEET 1: Summary by Specialty ──────────────────────────────────────
    const summaryRows = allSpecs.map(spec => {
      const rubric = getSpecialityRubric(spec.name);
      const specCandIds = new Set<number>();
      allApps.filter(a => a.specialityId === spec.id).forEach(a => specCandIds.add(a.candidateId));
      allPrefs.filter(p => p.specialityId === spec.id).forEach(p => specCandIds.add(p.candidateId));

      const specCandidates = candidates.filter(c => specCandIds.has(c.id));
      const mcqScores = specCandidates.map(c => getMcqScore(c, spec.id)).filter((v): v is number => v !== null);
      const mindScores = specCandidates.map(getMindMatterScore).filter((v): v is number => v !== null);
      const vivaScores = specCandidates.map(c => getSpecViva(c.id, spec.id)).filter((v): v is number => v !== null);

      const avg = (arr: number[]) => arr.length > 0 ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : null;

      const avgTotal = specCandidates.map(c => {
        const mcq = getMcqScore(c, spec.id) ?? 0;
        const mm = getMindMatterScore(c) ?? 0;
        const viva = getSpecViva(c.id, spec.id) ?? 0;
        return mcq + mm + viva;
      });

      return {
        "Specialty": spec.name,
        "Code": spec.code,
        "Total Candidates": specCandidates.length,
        "VIVA Evaluated": vivaScores.length,
        "MCQ Max": rubric.mcqMax,
        "Avg MCQ": avg(mcqScores) ?? "—",
        "Viva Max": rubric.vivaMax,
        "Avg VIVA": avg(vivaScores) ?? "—",
        "Avg Mind Matter (Max 10)": avg(mindScores) ?? "—",
        "Avg Total (Max 110)": avgTotal.length > 0 ? Math.round(avgTotal.reduce((a, b) => a + b, 0) / avgTotal.length * 10) / 10 : "—",
      };
    });

    // ── SHEET 2: Candidate Detail (Specialty-wise) ──────────────────────────
    const detailRows: Record<string, any>[] = [];
    for (const spec of allSpecs) {
      const rubric = getSpecialityRubric(spec.name);
      const specCandIds = new Set<number>();
      allApps.filter(a => a.specialityId === spec.id).forEach(a => specCandIds.add(a.candidateId));
      allPrefs.filter(p => p.specialityId === spec.id).forEach(p => specCandIds.add(p.candidateId));
      const specCandidates = candidates.filter(c => specCandIds.has(c.id));

      for (const c of specCandidates) {
        const mcq = getMcqScore(c, spec.id);
        const perSpecMcq = specMcqScoreMap.get(`${c.id}:${spec.id}`);
        const mm = getMindMatterScore(c);
        const viva = getSpecViva(c.id, spec.id);
        const latestVivaRow = allScores
          .filter(s => s.candidateId === c.id && s.specialityId === spec.id && !isMindMatterScore(s))
          .sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime())[0];
        const evaluatorName = latestVivaRow ? (allDoctors.find(d => d.id === latestVivaRow.doctorId)?.fullName ?? "Panel") : "—";
        const total = (mcq ?? 0) + (viva ?? 0) + (mm ?? 0);

        const row: Record<string, any> = {
          "Specialty": spec.name,
          "Candidate Name": c.fullName,
          "Candidate Code": c.candidateCode,
          "Common MCQ (/25)": rubric.hasSplitMcq
            ? (perSpecMcq?.commonScore != null ? Number(perSpecMcq.commonScore.toFixed(1)) : "—")
            : (rubric.mcqMax === 25 && mcq != null ? Number(mcq.toFixed(1)) : "—"),
          "Spec MCQ (/15)": rubric.hasSplitMcq
            ? (perSpecMcq?.specialityPartScore != null ? Number(perSpecMcq.specialityPartScore.toFixed(1)) : "—")
            : "—",
          "MCQ Score": mcq != null ? Number(mcq.toFixed(1)) : "—",
          "MCQ Max": rubric.mcqMax,
          "Doctor Viva": viva != null ? Number(viva.toFixed(1)) : "Pending",
          "Viva Max": rubric.vivaMax,
          "Mind Matter (Max 10)": mm != null ? Number(mm.toFixed(1)) : "—",
          "Panel Doctor": evaluatorName,
          "Total (Max 110)": (mcq !== null || viva !== null || mm !== null) ? Math.round(total * 10) / 10 : "—",
          "Status": c.status,
        };
        detailRows.push(row);
      }
    }

    // Sort by specialty then by total desc
    detailRows.sort((a, b) => {
      if (a["Specialty"] !== b["Specialty"]) return (a["Specialty"] as string).localeCompare(b["Specialty"]);
      const ta = typeof a["Total (Max 110)"] === "number" ? a["Total (Max 110)"] : -1;
      const tb = typeof b["Total (Max 110)"] === "number" ? b["Total (Max 110)"] : -1;
      return tb - ta;
    });

    // ── SHEET 3: Doctor Performance ─────────────────────────────────────────
    const doctorRows = allDoctors.map(doc => {
      const docScores = allScores.filter(s => s.doctorId === doc.id);
      const avgScore = docScores.length > 0 ? Math.round(docScores.reduce((a, s) => a + s.score, 0) / docScores.length * 10) / 10 : null;
      const specIds = [...new Set(docScores.map(s => s.specialityId).filter(Boolean))];
      const specNames = specIds.map(id => allSpecs.find(s => s.id === id)?.name).filter(Boolean).join(", ");

      return {
        "Doctor Name": doc.fullName,
        "Email": doc.email,
        "Specialty Panel(s)": specNames || "General",
        "Total Candidates Scored": docScores.length,
        "Avg Score Given": avgScore ?? "—",
        "Min Score": docScores.length > 0 ? Math.min(...docScores.map(s => s.score)) : "—",
        "Max Score": docScores.length > 0 ? Math.max(...docScores.map(s => s.score)) : "—",
      };
    });

    // ── Build Workbook ───────────────────────────────────────────────────────
    const wb = XLSX.utils.book_new();

    const wsSummary = XLSX.utils.json_to_sheet(summaryRows);
    wsSummary["!cols"] = summaryRows[0] ? Object.keys(summaryRows[0]).map((_, i) => ({ wch: i < 2 ? 35 : 22 })) : [];
    addAutoFilter(wsSummary);
    XLSX.utils.book_append_sheet(wb, wsSummary, "Specialty Summary");

    const wsDetail = XLSX.utils.json_to_sheet(detailRows);
    wsDetail["!cols"] = detailRows[0] ? Object.keys(detailRows[0]).map(() => ({ wch: 22 })) : [];
    addAutoFilter(wsDetail);
    XLSX.utils.book_append_sheet(wb, wsDetail, "Candidate Detail");

    const wsDoctor = XLSX.utils.json_to_sheet(doctorRows);
    wsDoctor["!cols"] = doctorRows[0] ? Object.keys(doctorRows[0]).map(() => ({ wch: 28 })) : [];
    addAutoFilter(wsDoctor);
    XLSX.utils.book_append_sheet(wb, wsDoctor, "Doctor Performance");

    const buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
    const today = new Date().toISOString().split("T")[0];
    res.setHeader("Content-Disposition", `attachment; filename="SAV_Specialty_Marks_Breakdown_${today}.xlsx"`);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.send(buffer);
  } catch (error: any) {
    res.status(500).json({ error: error.message || "Failed to export specialty breakdown" });
  }
});

// GET /interviews/viva-summary/:candidateId
router.get("/interviews/viva-summary/:candidateId", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator"), async (req, res) => {
  try {
    const candidateId = Number(req.params.candidateId);
    const specialityIdRaw = req.query.specialityId;
    const specialityId = specialityIdRaw ? Number(specialityIdRaw) : null;

    if (!specialityId) {
      res.status(400).json({ error: "specialityId query parameter is required" });
      return;
    }

    // 1. Get all interview panels for this speciality
    const panels = (await db.execute(sql`
      SELECT id, name, room_number FROM interview_panels 
      WHERE speciality_id = ${specialityId} AND is_mind_matter = FALSE
    `)).rows as Array<{ id: number; name: string; room_number: string }>;

    // 2. Get marks_entry_enabled panel members
    const panelIds = panels.map(p => p.id);
    let enabledMembers: Array<{ doctor_id: number; doctor_name: string; panel_name: string }> = [];
    if (panelIds.length > 0) {
      enabledMembers = (await db.execute(sql.raw(`
        SELECT ipm.doctor_id, u.full_name as doctor_name, ip.name as panel_name
        FROM interview_panel_members ipm
        JOIN users u ON u.id = ipm.doctor_id
        JOIN interview_panels ip ON ip.id = ipm.panel_id
        WHERE ipm.panel_id IN (${panelIds.join(",")}) AND ipm.marks_entry_enabled = TRUE
      `))).rows as any;
    }

    // 3. Get all scores submitted for this candidate & speciality
    const scores = await db.select().from(interviewScoresTable).where(
      and(
        eq(interviewScoresTable.candidateId, candidateId),
        eq(interviewScoresTable.specialityId, specialityId)
      )
    );

    // 4. Get active override if any
    const { vivaScoreOverridesTable } = await import("@workspace/db");
    const [override] = await db.select().from(vivaScoreOverridesTable).where(
      and(
        eq(vivaScoreOverridesTable.candidateId, candidateId),
        eq(vivaScoreOverridesTable.specialityId, specialityId)
      )
    );

    // 5. Build doctor score breakdown
    const doctors = enabledMembers.map(m => {
      const sc = scores.find(s => s.doctorId === m.doctor_id);
      return {
        doctorId: m.doctor_id,
        doctorName: m.doctor_name,
        panelName: m.panel_name,
        score: sc ? sc.score : null,
        remarks: sc ? sc.remarks : null,
        submittedAt: sc ? sc.submittedAt.toISOString() : null,
        marksEntryEnabled: true
      };
    });

    const submittedScores = doctors.filter(d => d.score !== null) as Array<{ score: number }>;
    const calculatedAverage = submittedScores.length > 0
      ? Number((submittedScores.reduce((sum, d) => sum + d.score, 0) / submittedScores.length).toFixed(2))
      : 0;

    const pendingDoctors = doctors.filter(d => d.score === null).map(d => d.doctorName);

    let overridingUser = null;
    if (override) {
      const [u] = await db.select().from(usersTable).where(eq(usersTable.id, override.overriddenBy));
      overridingUser = u ? u.fullName : `#${override.overriddenBy}`;
    }

    res.json({
      candidateId,
      specialityId,
      doctors,
      calculatedAverage,
      pendingDoctors,
      override: override ? {
        id: override.id,
        overrideScore: override.overrideScore,
        overrideReason: override.overrideReason,
        overriddenBy: overridingUser,
        overriddenAt: override.overriddenAt.toISOString()
      } : null
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// POST /interviews/viva-override
router.post("/interviews/viva-override", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator"), async (req, res) => {
  try {
    const { candidateId, specialityId, overrideScore, overrideReason } = req.body as {
      candidateId: number;
      specialityId: number;
      overrideScore: number;
      overrideReason: string;
    };

    if (!candidateId || !specialityId || overrideScore == null) {
      res.status(400).json({ error: "candidateId, specialityId, and overrideScore are required" });
      return;
    }

    const [specRow] = await db.select().from(specialitiesTable).where(eq(specialitiesTable.id, specialityId));
    const maxVivaAllowed = getVivaMaxForSpec(specRow?.name);
    if (overrideScore < 0 || overrideScore > maxVivaAllowed) {
      res.status(400).json({ error: `Override score must be between 0 and ${maxVivaAllowed}` });
      return;
    }

    const { vivaScoreOverridesTable } = await import("@workspace/db");

    // Upsert the override score record
    const existing = await db.select().from(vivaScoreOverridesTable).where(
      and(
        eq(vivaScoreOverridesTable.candidateId, candidateId),
        eq(vivaScoreOverridesTable.specialityId, specialityId)
      )
    );

    const now = new Date();
    let row;
    if (existing.length > 0) {
      [row] = await db.update(vivaScoreOverridesTable)
        .set({
          overrideScore,
          overrideReason: overrideReason || null,
          overriddenBy: req.user!.userId,
          overriddenAt: now
        })
        .where(eq(vivaScoreOverridesTable.id, existing[0]!.id))
        .returning();
    } else {
      [row] = await db.insert(vivaScoreOverridesTable).values({
        candidateId,
        specialityId,
        overrideScore,
        overrideReason: overrideReason || null,
        overriddenBy: req.user!.userId,
        overriddenAt: now
      }).returning();
    }

    // Recalculate status so ranks & scoring are updated
    const { recalculateCandidateStatus } = await import("./candidates");
    await recalculateCandidateStatus(candidateId);

    res.json(row);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /interviews/viva-override/:candidateId/:specialityId
router.delete("/interviews/viva-override/:candidateId/:specialityId", requireAuth, requireRole("super_admin", "program_admin", "central_exam_coordinator"), async (req, res) => {
  try {
    const candidateId = Number(req.params.candidateId);
    const specialityId = Number(req.params.specialityId);

    const { vivaScoreOverridesTable } = await import("@workspace/db");
    
    await db.delete(vivaScoreOverridesTable).where(
      and(
        eq(vivaScoreOverridesTable.candidateId, candidateId),
        eq(vivaScoreOverridesTable.specialityId, specialityId)
      )
    );

    // Recalculate status
    const { recalculateCandidateStatus } = await import("./candidates");
    await recalculateCandidateStatus(candidateId);

    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

export default router;

