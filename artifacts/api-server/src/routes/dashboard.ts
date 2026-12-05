import { Router } from "express";
import { desc, eq, sql, inArray } from "drizzle-orm";
import {
  readDb,
  candidatesTable,
  programsTable,
  specialitiesTable,
  candidatePreferencesTable,
  applicationsTable,
  examAttemptsTable,
  examsTable,
  interviewScoresTable,
  interviewPanelsTable,
  usersTable,
  applicationFormsTable,
  applicationSubmissionsTable,
} from "@workspace/db";
import { requireAuth, requireRole } from "../middleware/auth";

const router: Router = Router();

router.get("/dashboard/summary", requireAuth, async (req: any, res) => {
  const isMock = req.isMockMode || false;
  const programIdParam = req.query.programId;
  const selectedProgramId = programIdParam && programIdParam !== "all" ? Number(programIdParam) : null;

  try {
    // 1. Fetch all programs
    const allPrograms = await readDb
      .select()
      .from(programsTable)
      .where(eq(programsTable.isMock, isMock));

    // 2. Fetch specialities & forms for active program
    const allSpecsRaw = await readDb.select().from(specialitiesTable);
    const allFormsRaw = await readDb.select().from(applicationFormsTable);
    const allSubsRaw = await readDb.select().from(applicationSubmissionsTable).where(eq(applicationSubmissionsTable.isMock, isMock));

    const activeSpecs = selectedProgramId
      ? allSpecsRaw.filter((s) => s.programId === selectedProgramId)
      : allSpecsRaw;

    const activeForms = selectedProgramId
      ? allFormsRaw.filter((f) => f.programId === selectedProgramId)
      : allFormsRaw;

    const activeSpecIds = new Set(activeSpecs.map((s) => s.id));
    const activeFormIds = new Set(activeForms.map((f) => f.id));

    // Submissions belonging to this program's forms
    const programSubmissions = selectedProgramId
      ? allSubsRaw.filter((s) => activeFormIds.has(s.formId))
      : allSubsRaw;

    const programSubCandIds = new Set(programSubmissions.map((s) => s.candidateId).filter((id): id is number => typeof id === "number" && id > 0));
    const programSubEmails = new Set(programSubmissions.map((s) => s.email.toLowerCase().trim()).filter(Boolean));

    // 3. Filter preferences and applications for active specialities
    const allPrefsRaw = await readDb.select().from(candidatePreferencesTable);
    const allAppsRaw = await readDb.select().from(applicationsTable);

    const allPrefs = selectedProgramId
      ? allPrefsRaw.filter((p) => activeSpecIds.has(p.specialityId))
      : allPrefsRaw;

    const allApps = selectedProgramId
      ? allAppsRaw.filter((a) => activeSpecIds.has(a.specialityId))
      : allAppsRaw;

    // Strict Set of Candidate IDs belonging to this program
    const specCandIds = new Set([
      ...allPrefs.map((p) => p.candidateId),
      ...allApps.map((a) => a.candidateId),
    ]);

    const allCandidatesRaw = await readDb
      .select()
      .from(candidatesTable)
      .where(eq(candidatesTable.isMock, isMock));

    // A candidate belongs to this program ONLY IF they have preferences/applications in its specialities OR submissions in its forms (exclude rejected)
    const allCandidates = (selectedProgramId
      ? allCandidatesRaw.filter((c) => specCandIds.has(c.id) || programSubCandIds.has(c.id) || programSubEmails.has(c.email.toLowerCase().trim()))
      : allCandidatesRaw).filter((c) => c.status !== "rejected");

    const candidateIdSet = new Set(allCandidates.map((c) => c.id));

    // 4. Panels strictly belonging to this program
    const allPanels = await readDb
      .select()
      .from(interviewPanelsTable)
      .where(eq(interviewPanelsTable.isActive, true));

    const activePanels = selectedProgramId
      ? allPanels.filter((p) => p.programId === selectedProgramId || (p.specialityId && activeSpecIds.has(p.specialityId)))
      : allPanels;

    // 5. Exam Attempts strictly belonging to this program's candidates
    const allAttemptsRaw = await readDb.select().from(examAttemptsTable);
    const attempts = selectedProgramId
      ? allAttemptsRaw.filter((a) => candidateIdSet.has(a.candidateId))
      : allAttemptsRaw;

    const completedAttempts = attempts.filter((a) => a.submittedAt !== null);
    const mcqScores = completedAttempts.map((a) => a.score).filter((s): s is number => typeof s === "number");
    const avgMcqScore = mcqScores.length > 0 ? mcqScores.reduce((acc, v) => acc + v, 0) / mcqScores.length : 0;
    const maxMcqScore = mcqScores.length > 0 ? Math.max(...mcqScores) : 0;

    // 6. Psychometric / Mind Mapping
    const psychoScores = allCandidates
      .map((c) => (c.psychometricScore ? parseFloat(c.psychometricScore) : null))
      .filter((s): s is number => typeof s === "number" && !isNaN(s));
    const avgPsychoScore = psychoScores.length > 0 ? psychoScores.reduce((acc, v) => acc + v, 0) / psychoScores.length : 0;

    // 7. Interview Scores strictly belonging to this program's candidates
    const allInterviewScoresRaw = await readDb.select().from(interviewScoresTable);
    const allInterviewScores = selectedProgramId
      ? allInterviewScoresRaw.filter((i) => candidateIdSet.has(i.candidateId) && (i.specialityId ? activeSpecIds.has(i.specialityId) : true))
      : allInterviewScoresRaw;

    const validInterviewScores = allInterviewScores.map((i) => i.score).filter((s): s is number => typeof s === "number");
    const avgInterviewScore = validInterviewScores.length > 0 ? validInterviewScores.reduce((acc, v) => acc + v, 0) / validInterviewScores.length : 0;

    // 8. Total seats
    const totalSeats = activeSpecs.reduce((acc, s) => acc + (s.seats || 0), 0);
    const allocatedCandidates = allCandidates.filter((c) => c.status === "allocated").length;

    // 9. Specialization Metrics (scoped strictly to non-rejected active candidates)
    const specialityMetrics = activeSpecs.map((s) => {
      const prefCandIds = new Set(allPrefs.filter((p) => p.specialityId === s.id && candidateIdSet.has(p.candidateId)).map((p) => p.candidateId));
      const appCandIds = new Set(allApps.filter((a) => a.specialityId === s.id && candidateIdSet.has(a.candidateId)).map((a) => a.candidateId));
      const unionCandIds = new Set([...prefCandIds, ...appCandIds]);
      const applicantCount = unionCandIds.size;

      const specApps = allApps.filter((a) => a.specialityId === s.id);
      const completedApps = specApps.filter((a) => a.status === "completed").length;

      const specInterviews = allInterviewScores.filter((i) => i.specialityId === s.id);
      const specInterviewAvg = specInterviews.length > 0
        ? specInterviews.reduce((acc: number, v) => acc + (typeof v.score === "number" ? v.score : 0), 0) / specInterviews.length
        : 0;

      const candAttempts = attempts.filter((a) => unionCandIds.has(a.candidateId) && a.submittedAt !== null);
      const candMcqScores = candAttempts.map((a) => a.score).filter((sc): sc is number => typeof sc === "number");
      const specMcqAvg = candMcqScores.length > 0
        ? candMcqScores.reduce((acc, v) => acc + v, 0) / candMcqScores.length
        : 0;

      const specAllocated = allCandidates.filter((c) => c.status === "allocated" && unionCandIds.has(c.id)).length;

      return {
        id: s.id,
        name: s.name,
        code: s.code || "GEN",
        seats: s.seats || 0,
        applicantCount,
        totalApplications: specApps.length,
        interviewCompletedCount: completedApps || allCandidates.filter((c) => (c.status === "interview_completed" || c.status === "allocated") && unionCandIds.has(c.id)).length,
        allocatedCount: specAllocated,
        avgMcqScore: specMcqAvg,
        avgInterviewScore: specInterviewAvg,
      };
    });

    // 10. Recent Activity Feed strictly for this program's candidates
    const exams = await readDb.select().from(examsTable).where(eq(examsTable.isMock, isMock));
    const users = await readDb.select().from(usersTable);

    type ActivityItem = { id: string; kind: string; title: string; subtitle: string | null; at: string; badgeColor: string };
    const recentActivity: ActivityItem[] = [];

    // Recent registrations
    const recentCandidates = [...allCandidates].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, 5);
    for (const c of recentCandidates) {
      recentActivity.push({
        id: `cand-${c.id}`,
        kind: "registration",
        title: `${c.fullName}`,
        subtitle: `Registered / Approved (${c.candidateCode})`,
        at: c.createdAt.toISOString(),
        badgeColor: "emerald",
      });
    }

    // Recent attempts (only for candidates belonging to this program)
    const recentAttempts = [...attempts].sort((a, b) => (b.submittedAt ?? b.startedAt).getTime() - (a.submittedAt ?? a.startedAt).getTime()).slice(0, 5);
    for (const a of recentAttempts) {
      const cand = allCandidates.find((c) => c.id === a.candidateId);
      if (!cand) continue;
      const e = exams.find((x) => x.id === a.examId);
      recentActivity.push({
        id: `att-${a.id}`,
        kind: a.submittedAt ? "exam_submitted" : "exam_started",
        title: `${cand.fullName} ${a.submittedAt ? "completed" : "started"} exam`,
        subtitle: `${e?.title ?? "MCQ Exam"} • Score: ${a.score !== null ? a.score.toFixed(1) : "In Progress"}`,
        at: (a.submittedAt ?? a.startedAt).toISOString(),
        badgeColor: a.submittedAt ? "amber" : "blue",
      });
    }

    // Recent interviews (only for candidates belonging to this program)
    const recentInterviews = [...allInterviewScores].sort((a, b) => b.submittedAt.getTime() - a.submittedAt.getTime()).slice(0, 5);
    for (const iv of recentInterviews) {
      const cand = allCandidates.find((c) => c.id === iv.candidateId);
      if (!cand) continue;
      const doc = users.find((u) => u.id === iv.doctorId);
      const spec = allSpecsRaw.find((s) => s.id === iv.specialityId);
      recentActivity.push({
        id: `int-${iv.id}`,
        kind: "interview_scored",
        title: `Dr. ${doc?.fullName?.replace(/^Dr\.?\s*/i, "") ?? "Evaluator"} evaluated ${cand.fullName}`,
        subtitle: `${spec?.name ?? "Specialty"} • Score: ${iv.score.toFixed(1)}/50`,
        at: iv.submittedAt.toISOString(),
        badgeColor: "indigo",
      });
    }

    recentActivity.sort((a, b) => (a.at < b.at ? 1 : -1));

    const currentDate = new Date().toLocaleDateString("en-IN", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    });

    const activeProgram = allPrograms.find((p) => p.id === selectedProgramId);

    const approvedCandidatesCount = allCandidates.filter(
      (c) => c.status === "approved" || c.status === "interview_completed" || c.status === "allocated"
    ).length;
    const absentCount = allCandidates.filter((c) => c.isAbsent).length;
    const pendingCandidatesCount = allCandidates.filter((c) => c.status === "pending").length;
    const interviewCompletedCandidatesCount = allCandidates.filter(
      (c) => c.status === "interview_completed" || c.status === "allocated"
    ).length;
    const paidSubmissionsCount = programSubmissions.filter((s) => (s.paidAmount && s.paidAmount > 0) || s.paymentId).length;
    const scheduledAppCandIds = new Set(allApps.filter((a) => a.batchId !== null || a.interviewSlot !== null).map((a) => a.candidateId));
    const callLettersIssuedCount = allCandidates.filter((c) => scheduledAppCandIds.has(c.id)).length;

    res.json({
      programs: allPrograms.map((p) => ({
        id: p.id,
        name: p.name,
        code: p.code,
        category: p.category,
        academicYear: p.academicYear,
      })),
      selectedProgramId,
      selectedProgramName: activeProgram?.name || (selectedProgramId ? "Selected Program" : "All Programs"),
      overall: {
        totalApplicants: allCandidates.length,
        totalApplications: specialityMetrics.reduce((acc, m) => acc + m.applicantCount, 0),
        absentCount,
        currentDate,
      },
      stages: {
        candidates: {
          total: allCandidates.length,
          paidCount: paidSubmissionsCount,
          pendingReview: pendingCandidatesCount,
          approved: approvedCandidatesCount,
          interviewCompleted: interviewCompletedCandidatesCount,
          allocated: allocatedCandidates,
          callLettersIssued: callLettersIssuedCount,
        },
        applications: {
          total: allCandidates.length,
          paidCount: paidSubmissionsCount,
          pendingCount: Math.max(0, allCandidates.length - paidSubmissionsCount),
        },
        approvals: {
          approvedCount: approvedCandidatesCount,
          pendingCount: pendingCandidatesCount,
        },
        callLetters: {
          issuedCount: callLettersIssuedCount,
          scheduledCount: allApps.filter((a) => a.batchId !== null || a.interviewSlot !== null).length,
        },
        interviews: {
          completedCount: interviewCompletedCandidatesCount,
          inProgressCount: allCandidates.filter((c) => c.status === "approved").length,
          activePanelsCount: activePanels.length,
        },
        selections: {
          totalSeats,
          allocatedSeats: allocatedCandidates,
          vacantSeats: Math.max(0, totalSeats - allocatedCandidates),
          offerLettersIssued: allocatedCandidates,
        },
        mcq: {
          totalAssigned: allCandidates.length,
          attemptsCount: 0,
          completedCount: 0,
          avgScore: 0,
          maxScore: 0,
        },
        psychometric: {
          totalAssigned: allCandidates.length,
          completedCount: 0,
          avgScore: 0,
        },
        interview: {
          totalApplications: allApps.length > 0 ? allApps.length : allPrefs.length,
          completedCount: interviewCompletedCandidatesCount,
          inProgressCount: allCandidates.filter((c) => c.status === "approved").length,
          avgScore: 0,
          activePanelsCount: activePanels.length,
        },
        merit: {
          totalSeats,
          allocatedSeats: allocatedCandidates,
          vacantSeats: Math.max(0, totalSeats - allocatedCandidates),
        },
      },
      specialities: specialityMetrics,
      recentActivity: recentActivity.slice(0, 10),
    });
  } catch (error: any) {
    req.log?.error?.({ err: error }, "Failed to fetch dashboard summary");
    res.status(500).json({ error: error.message || "Failed to load dashboard metrics" });
  }
});

// Doctor / Super Admin: Get Doctor View panel statistics (supports ?panelId= selection)
router.get("/dashboard/doctor-stats", requireAuth, requireRole("doctor", "super_admin", "program_admin", "central_exam_coordinator"), async (req: any, res) => {
  const doctorId = req.user!.userId;
  const userRole = req.user!.role;
  const isMockMode = Boolean(req.isMockMode);
  const requestedPanelId = req.query["panelId"] ? Number(req.query["panelId"]) : null;

  const panelQuery = userRole === "doctor"
    ? await readDb.execute(sql`
        SELECT ip.id as panel_id, ip.name as panel_name, ip.room_number, ip.exam_date, ip.speciality_id,
               ip.is_mind_matter, ipm.marks_entry_enabled,
               s.name as speciality_name
        FROM interview_panel_members ipm
        JOIN interview_panels ip ON ip.id = ipm.panel_id
        LEFT JOIN specialities s ON s.id = ip.speciality_id
        WHERE ipm.doctor_id = ${doctorId} AND ip.is_active = TRUE AND ip.is_mock = ${isMockMode}
        ORDER BY ip.is_mind_matter DESC, ip.id ASC
      `)
    : await readDb.execute(sql`
        SELECT ip.id as panel_id, ip.name as panel_name, ip.room_number, ip.exam_date, ip.speciality_id,
               ip.is_mind_matter, TRUE as marks_entry_enabled,
               s.name as speciality_name
        FROM interview_panels ip
        LEFT JOIN specialities s ON s.id = ip.speciality_id
        WHERE ip.is_active = TRUE AND ip.is_mock = ${isMockMode}
        ORDER BY ip.is_mind_matter DESC, ip.id ASC
      `);

  const allActivePanels = panelQuery.rows as Array<{
    panel_id: number;
    panel_name: string;
    room_number?: string | null;
    exam_date?: string | null;
    speciality_id: number | null;
    is_mind_matter: boolean | number;
    marks_entry_enabled: boolean | number;
    speciality_name: string | null;
  }>;

  const todayStr = new Date().toLocaleDateString("en-GB").replace(/\//g, ".");
  const activePanel = (requestedPanelId
    ? allActivePanels.find((p) => Number(p.panel_id) === requestedPanelId)
    : undefined)
    ?? allActivePanels.find((p) => p.exam_date === todayStr)
    ?? allActivePanels[0];

  let totalAssigned = 0;
  let totalCompleted = 0;
  let remaining = 0;
  let avgInterviewMinutes: number | null = null;
  let panelName: string | null = null;
  let specialityName: string | null = null;
  const panelId = activePanel?.panel_id ?? null;
  const panelSpecialityId = activePanel?.speciality_id ?? null;
  const isMindMatterPanel = activePanel?.is_mind_matter === true || activePanel?.is_mind_matter === 1;
  const marksEntryEnabled = userRole === "super_admin" || activePanel?.marks_entry_enabled === true || activePanel?.marks_entry_enabled === 1;

  if (activePanel) {
    panelName = activePanel.panel_name;
    specialityName = activePanel.speciality_name;

    if (isMindMatterPanel) {
      const mmCountQuery = await readDb.execute(sql`
        SELECT COUNT(*) as total,
               SUM(CASE WHEN (c.psychometric_score IS NOT NULL AND c.psychometric_score != '')
                          OR EXISTS (SELECT 1 FROM interview_scores ist WHERE ist.candidate_id = c.id AND ist.speciality_id IS NULL)
                        THEN 1 ELSE 0 END) as completed_count
        FROM candidates c
        WHERE c.status != 'rejected' AND c.is_mock = ${isMockMode}
      `);
      const row = mmCountQuery.rows[0] as { total: string; completed_count: string } | undefined;
      totalAssigned = Number(row?.total ?? 0);
      totalCompleted = Number(row?.completed_count ?? 0);
      remaining = Math.max(0, totalAssigned - totalCompleted);
    } else {
      const queueCountQuery = await readDb.execute(sql`
        SELECT COUNT(*) as total,
               SUM(CASE WHEN status IN ('done', 'completed') THEN 1 ELSE 0 END) as completed_count
        FROM panel_queue
        WHERE panel_id = ${activePanel.panel_id}
      `);
      const row = queueCountQuery.rows[0] as { total: string; completed_count: string } | undefined;
      totalAssigned = Number(row?.total ?? 0);
      totalCompleted = Number(row?.completed_count ?? 0);
      remaining = Math.max(0, totalAssigned - totalCompleted);

      // If panel_queue was not yet populated or smaller, count all matching candidates for this speciality directly
      if (panelSpecialityId) {
        const targetSpec = (activePanel.speciality_name || "").toLowerCase().trim();
        const specCountQuery = await readDb.execute(sql`
          SELECT COUNT(DISTINCT c.id) as total,
                 SUM(CASE WHEN EXISTS (
                   SELECT 1 FROM interview_scores ist 
                   WHERE ist.candidate_id = c.id AND ist.speciality_id = ${panelSpecialityId}
                 ) THEN 1 ELSE 0 END) as completed_count
          FROM candidates c
          LEFT JOIN application_submissions sub ON (sub.candidate_id = c.id OR LOWER(sub.email) = LOWER(c.email))
          WHERE c.status != 'rejected' AND c.is_mock = ${isMockMode}
            AND (
              EXISTS (SELECT 1 FROM candidate_preferences cp WHERE cp.candidate_id = c.id AND cp.speciality_id = ${panelSpecialityId})
              OR EXISTS (SELECT 1 FROM applications a WHERE a.candidate_id = c.id AND a.speciality_id = ${panelSpecialityId})
              OR (
                sub.specialization IS NOT NULL AND (
                  LOWER(sub.specialization) LIKE '%' || LOWER(${targetSpec}) || '%'
                  OR (${targetSpec} = 'vitreo retina' AND (LOWER(sub.specialization) LIKE '%vitreo%' OR LOWER(sub.specialization) LIKE '%vr%'))
                  OR (${targetSpec} = 'medical retina' AND (LOWER(sub.specialization) LIKE '%medical retina%' OR LOWER(sub.specialization) LIKE '%mr%'))
                  OR (${targetSpec} = 'pediatric ophthalmology' AND (LOWER(sub.specialization) LIKE '%pediatric%' OR LOWER(sub.specialization) LIKE '%paediatric%' OR LOWER(sub.specialization) LIKE '%ped%'))
                  OR (${targetSpec} = 'phaco refractive' AND (LOWER(sub.specialization) LIKE '%phaco%' OR LOWER(sub.specialization) LIKE '%pr%'))
                  OR (${targetSpec} = 'iol fellowship' AND (LOWER(sub.specialization) LIKE '%iol%' OR LOWER(sub.specialization) LIKE '%cataract%'))
                  OR (${targetSpec} = 'cornea' AND LOWER(sub.specialization) LIKE '%cornea%')
                  OR (${targetSpec} = 'glaucoma' AND LOWER(sub.specialization) LIKE '%glaucoma%')
                  OR (${targetSpec} = 'oculoplasty' AND (LOWER(sub.specialization) LIKE '%oculo%' OR LOWER(sub.specialization) LIKE '%op%'))
                )
              )
            )
        `);
        const specRow = specCountQuery.rows[0] as { total: string; completed_count: string } | undefined;
        const directTotal = Number(specRow?.total ?? 0);
        const directCompleted = Number(specRow?.completed_count ?? 0);
        if (directTotal > totalAssigned) {
          totalAssigned = directTotal;
        }
        if (directCompleted > totalCompleted) {
          totalCompleted = directCompleted;
        }
        remaining = Math.max(0, totalAssigned - totalCompleted);
      }
    }
  } else {
    const assignRows = await readDb.execute(sql`
      SELECT COUNT(*) as total,
             SUM(CASE WHEN da.status = 'completed' THEN 1 ELSE 0 END) as done
      FROM doctor_assignments da
      WHERE da.doctor_id = ${doctorId}
    `);
    const row = assignRows.rows[0] as { total: string; done: string } | undefined;
    totalAssigned = Number(row?.total ?? 0);
    totalCompleted = Number(row?.done ?? 0);
    remaining = Math.max(0, totalAssigned - totalCompleted);
  }

  try {
    const avgQuery = userRole === "doctor"
      ? await readDb.execute(sql`
          SELECT AVG(EXTRACT(EPOCH FROM (ist.submitted_at - pq.called_at)) / 60) as avg_minutes
          FROM interview_scores ist
          JOIN panel_queue pq ON pq.candidate_id = ist.candidate_id
          WHERE ist.doctor_id = ${doctorId}
            AND pq.called_at IS NOT NULL
            AND ist.submitted_at >= pq.called_at
            AND EXTRACT(EPOCH FROM (ist.submitted_at - pq.called_at)) < 7200
        `)
      : await readDb.execute(sql`
          SELECT AVG(EXTRACT(EPOCH FROM (ist.submitted_at - pq.called_at)) / 60) as avg_minutes
          FROM interview_scores ist
          JOIN panel_queue pq ON pq.candidate_id = ist.candidate_id
          WHERE pq.called_at IS NOT NULL
            AND ist.submitted_at >= pq.called_at
            AND EXTRACT(EPOCH FROM (ist.submitted_at - pq.called_at)) < 7200
        `);
    const avgRow = avgQuery.rows[0] as { avg_minutes: string | null } | undefined;
    if (avgRow?.avg_minutes != null && !isNaN(Number(avgRow.avg_minutes))) {
      avgInterviewMinutes = Math.round(Number(avgRow.avg_minutes) * 10) / 10;
    }
  } catch {
    avgInterviewMinutes = null;
  }

  const recentScores = userRole === "doctor"
    ? await readDb.execute(sql`
        SELECT ist.id, ist.candidate_id, ist.score, ist.submitted_at,
               c.full_name as candidate_name, c.candidate_code
        FROM interview_scores ist
        JOIN candidates c ON c.id = ist.candidate_id
        WHERE ist.doctor_id = ${doctorId} AND c.is_mock = ${isMockMode}
        ORDER BY ist.submitted_at DESC
        LIMIT 5
      `)
    : activePanel && isMindMatterPanel
    ? await readDb.execute(sql`
        SELECT ist.id, ist.candidate_id, ist.score, ist.submitted_at,
               c.full_name as candidate_name, c.candidate_code
        FROM interview_scores ist
        JOIN candidates c ON c.id = ist.candidate_id
        WHERE ist.speciality_id IS NULL AND c.is_mock = ${isMockMode}
        ORDER BY ist.submitted_at DESC
        LIMIT 5
      `)
    : activePanel && panelSpecialityId
    ? await readDb.execute(sql`
        SELECT ist.id, ist.candidate_id, ist.score, ist.submitted_at,
               c.full_name as candidate_name, c.candidate_code
        FROM interview_scores ist
        JOIN candidates c ON c.id = ist.candidate_id
        WHERE ist.speciality_id = ${panelSpecialityId} AND c.is_mock = ${isMockMode}
        ORDER BY ist.submitted_at DESC
        LIMIT 5
      `)
    : await readDb.execute(sql`
        SELECT ist.id, ist.candidate_id, ist.score, ist.submitted_at,
               c.full_name as candidate_name, c.candidate_code
        FROM interview_scores ist
        JOIN candidates c ON c.id = ist.candidate_id
        WHERE c.is_mock = ${isMockMode}
        ORDER BY ist.submitted_at DESC
        LIMIT 5
      `);

  res.json({
    panelId,
    panelName,
    roomNumber: activePanel?.room_number ?? null,
    examDate: activePanel?.exam_date ?? null,
    specialityId: panelSpecialityId,
    specialityName,
    isMindMatterPanel,
    marksEntryEnabled,
    panels: allActivePanels.map((p) => ({
      panelId: Number(p.panel_id),
      panelName: String(p.panel_name ?? ""),
      roomNumber: p.room_number ? String(p.room_number) : null,
      examDate: p.exam_date ? String(p.exam_date) : null,
      specialityId: p.speciality_id != null ? Number(p.speciality_id) : null,
      specialityName: p.speciality_name ?? null,
      isMindMatter: p.is_mind_matter === true || p.is_mind_matter === 1,
      marksEntryEnabled: userRole === "super_admin" || p.marks_entry_enabled === true || p.marks_entry_enabled === 1,
    })),
    totalAssigned,
    totalCompleted,
    remaining,
    avgInterviewMinutes,
    recentlyScoredCandidates: recentScores.rows.map((r: any) => ({
      id: Number(r.id),
      candidateId: Number(r.candidate_id),
      candidateName: String(r.candidate_name ?? ""),
      candidateCode: String(r.candidate_code ?? ""),
      score: Number(r.score),
      scoredAt: r.submitted_at ? new Date(r.submitted_at as string).toISOString() : null,
    })),
  });
});

export default router;
