import { Router } from "express";
import { eq, inArray } from "drizzle-orm";
import { 
  readDb, 
  specialitiesTable, 
  candidatesTable, 
  unitsTable,
  programsTable,
  applicationSubmissionsTable
} from "@workspace/db";
import { requireAuth, requireRole } from "../middleware/auth";
import { computeScoresForProgram, getSpecialitySegment } from "../lib/scoring";
import { getSpecialityRubric, FELLOWSHIP_TOTAL_MAX } from "../lib/rubrics";
import { generateRankSheetPdf, type SpecialityRankSheetGroup } from "../lib/attendance-and-ranks";
import * as XLSX from "xlsx";

const router: Router = Router();

// Styled spreadsheet helper constants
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

interface RankingFilterParams {
  specFilter?: number;
  segmentFilter?: string;
  examFilter?: number;
  vivaStatusFilter?: string;
  statusFilter?: string;
  searchQuery?: string;
}

function parseRankingFilters(query: Record<string, any>): RankingFilterParams {
  const parseNum = (key: string) => {
    const val = query[key];
    if (!val || val === "all") return undefined;
    const num = Number(val);
    return Number.isFinite(num) && num > 0 ? num : undefined;
  };
  const parseStr = (key: string) => {
    const val = query[key];
    if (!val || val === "all") return undefined;
    const s = String(val).trim();
    return s.length > 0 ? s : undefined;
  };
  return {
    specFilter: parseNum("specialityId"),
    segmentFilter: parseStr("segment"),
    examFilter: parseNum("examId"),
    vivaStatusFilter: parseStr("vivaStatus"),
    statusFilter: parseStr("status"),
    searchQuery: parseStr("q"),
  };
}

function matchesVivaStatusFilter(
  vivaStatus: "complete" | "pending" | "override",
  filter?: string
): boolean {
  if (!filter) return true;
  if (filter === "evaluated") return vivaStatus === "complete" || vivaStatus === "override";
  return vivaStatus === filter;
}

function matchesAdmissionStatusFilter(candStatus: string | null | undefined, filter?: string): boolean {
  if (!filter) return true;
  const normalized = (candStatus || "pending").toLowerCase();
  if (filter.toLowerCase() === "allocated") {
    return normalized === "allocated" || normalized === "accepted" || normalized === "upgraded";
  }
  return normalized === filter.toLowerCase();
}

function matchesSearchFilter(
  score: { fullName: string; candidateCode: string },
  cand: { email?: string | null; phone?: string | null } | undefined,
  q?: string
): boolean {
  if (!q) return true;
  const needle = q.toLowerCase();
  return (
    score.fullName.toLowerCase().includes(needle) ||
    score.candidateCode.toLowerCase().includes(needle) ||
    (cand?.email || "").toLowerCase().includes(needle) ||
    (cand?.phone || "").toLowerCase().includes(needle)
  );
}

async function loadFilteredRankingContext(
  programId: number,
  isMock: boolean,
  filters: RankingFilterParams
) {
  let scores = await computeScoresForProgram(programId, isMock);

  if (filters.examFilter) {
    const { examAttemptsTable, candidateExamAssignmentsTable } = await import("@workspace/db");
    const [examAttempts, examAssignments] = await Promise.all([
      readDb.select().from(examAttemptsTable).where(eq(examAttemptsTable.examId, filters.examFilter)),
      readDb.select().from(candidateExamAssignmentsTable).where(eq(candidateExamAssignmentsTable.examId, filters.examFilter)),
    ]);
    const examCandIds = new Set([
      ...examAttempts.map((a) => a.candidateId),
      ...examAssignments.map((a) => a.candidateId),
    ]);
    scores = scores.filter((s) => examCandIds.has(s.candidateId));
  }

  const allSpecs = await readDb
    .select()
    .from(specialitiesTable)
    .where(eq(specialitiesTable.programId, programId));

  const candidateIds = scores.map((s) => s.candidateId);
  const candidates =
    candidateIds.length > 0
      ? await readDb.select().from(candidatesTable).where(inArray(candidatesTable.id, candidateIds))
      : [];
  const candMap = new Map(candidates.map((c) => [c.id, c]));

  if (filters.specFilter) {
    scores = scores.filter((s) => s.specialityScores[filters.specFilter!] !== undefined);
  }

  if (filters.segmentFilter) {
    scores = scores.filter((s) =>
      s.preferenceSpecIds.some((id) => {
        const spec = allSpecs.find((sp) => sp.id === id);
        return spec ? getSpecialitySegment(spec.name) === filters.segmentFilter : false;
      })
    );
  }

  if (filters.statusFilter) {
    scores = scores.filter((s) =>
      matchesAdmissionStatusFilter(candMap.get(s.candidateId)?.status, filters.statusFilter)
    );
  }

  if (filters.searchQuery) {
    scores = scores.filter((s) =>
      matchesSearchFilter(s, candMap.get(s.candidateId), filters.searchQuery)
    );
  }

  const filteredSpecs = allSpecs.filter((spec) => {
    if (filters.specFilter && spec.id !== filters.specFilter) return false;
    if (filters.segmentFilter && getSpecialitySegment(spec.name) !== filters.segmentFilter) return false;
    return true;
  });

  return { scores, allSpecs, filteredSpecs, candidates, candMap };
}

// GET /rankings — get ranked candidates list
router.get(
  "/rankings",
  requireAuth,
  requireRole("super_admin", "program_admin", "central_exam_coordinator"),
  async (req, res) => {
    const programId = Number(req.query["programId"]);
    if (!programId) { res.status(400).json({ error: "programId required" }); return; }

    try {
      const filters = parseRankingFilters(req.query as Record<string, any>);
      const { scores, allSpecs, candidates } = await loadFilteredRankingContext(
        programId,
        Boolean((req as any).isMockMode),
        filters
      );

      const unitIds = [...new Set(candidates.map((c) => c.unitId).filter(Boolean))] as number[];
      const units =
        unitIds.length > 0
          ? await readDb.select().from(unitsTable).where(inArray(unitsTable.id, unitIds))
          : [];

      const filteredScores = filters.vivaStatusFilter
        ? scores.filter((s) => {
            const targetSpecId = filters.specFilter || s.preferenceSpecIds[0];
            const vivaStatus = targetSpecId ? (s.specialityVivaStatus[targetSpecId] ?? "complete") : "complete";
            return matchesVivaStatusFilter(vivaStatus, filters.vivaStatusFilter);
          })
        : scores;

      res.json(filteredScores.map((s) => {
        const topSpecId = filters.specFilter || s.preferenceSpecIds[0];
        const topSpec = topSpecId ? allSpecs.find((x) => x.id === topSpecId) : null;

        const cand = candidates.find((c) => c.id === s.candidateId);
        const unit = cand?.unitId ? units.find((u) => u.id === cand.unitId) : null;

        const vivaStatus = filters.specFilter
          ? (s.specialityVivaStatus[filters.specFilter] ?? "complete")
          : (topSpecId ? (s.specialityVivaStatus[topSpecId] ?? "complete") : "complete");
        const enabledDoctorCount = filters.specFilter
          ? (s.specialityEnabledDoctorCount[filters.specFilter] ?? 0)
          : (topSpecId ? (s.specialityEnabledDoctorCount[topSpecId] ?? 0) : 0);

        const activeMcq = filters.specFilter
          ? (s.specialityMcqScores?.[filters.specFilter] ?? s.mcqScore)
          : (topSpecId ? (s.specialityMcqScores?.[topSpecId] ?? s.mcqScore) : s.mcqScore);
        const activeMcqParts = filters.specFilter
          ? s.specialityMcqParts?.[filters.specFilter]
          : (topSpecId ? s.specialityMcqParts?.[topSpecId] : undefined);
        const activeRubric = getSpecialityRubric(topSpec?.name);

        return {
          candidateId: s.candidateId,
          candidateCode: s.candidateCode,
          fullName: s.fullName,
          mcqScore: activeMcq,
          mcqCommonScore: activeMcqParts?.commonScore ?? null,
          mcqSpecPartScore: activeMcqParts?.specialityPartScore ?? null,
          hasSplitMcq: activeRubric.hasSplitMcq,
          mcqCommonMax: activeRubric.mcqCommonMax,
          mcqSpecMax: activeRubric.mcqSpecMax,
          mcqMax: activeRubric.mcqMax,
          vivaMax: activeRubric.vivaMax,
          totalMax: FELLOWSHIP_TOTAL_MAX,
          psychometricScore: s.psychometricScore,
          interviewScore: filters.specFilter ? (s.specialityInterviewScores[filters.specFilter] ?? 0) : s.interviewScore,
          totalScore: filters.specFilter ? (s.specialityScores[filters.specFilter] ?? 0) : s.totalScore,
          rank: filters.specFilter ? (s.specialityRanks[filters.specFilter] ?? null) : null,
          specialityRank: topSpecId ? (s.specialityRanks[topSpecId] ?? null) : null,
          segmentRank: null,
          topPreference: topSpec?.name ?? null,
          appliedSpecialityNames: s.preferenceSpecIds.map((id) => allSpecs.find((sp) => sp.id === id)?.name).filter(Boolean),
          specialityBreakdown: s.preferenceSpecIds.map((id) => {
            const sp = allSpecs.find((x) => x.id === id);
            const r = getSpecialityRubric(sp?.name);
            const parts = s.specialityMcqParts?.[id];
            return {
              specialityId: id,
              specialityName: sp?.name ?? "",
              specialityCode: sp?.code ?? "",
              mcqScore: s.specialityMcqScores?.[id] ?? s.mcqScore,
              mcqCommonScore: parts?.commonScore ?? null,
              mcqSpecPartScore: parts?.specialityPartScore ?? null,
              hasSplitMcq: r.hasSplitMcq,
              mcqMax: r.mcqMax,
              vivaMax: r.vivaMax,
              vivaScore: s.specialityInterviewScores[id] ?? 0,
              totalScore: s.specialityScores[id] ?? 0,
              totalMax: r.totalMax,
              rank: s.specialityRanks[id] ?? null,
              vivaStatus: s.specialityVivaStatus[id] ?? "pending",
            };
          }),
          unitName: unit?.name ?? null,
          status: cand?.status ?? "pending",
          preferredLocations: topSpecId ? (s.preferredLocations[topSpecId] ?? []) : [],
          phone: cand?.phone ?? "",
          email: cand?.email ?? "",
          vivaStatus,
          enabledDoctorCount,
          isPendingViva: vivaStatus === "pending",
        };
      }));

    } catch (e) {
      res.status(500).json({ error: String(e) });
    }
  }
);

// GET /rankings/export — Export separate rank sheets per specialization + consolidated merit list as Excel workbook
router.get(
  "/rankings/export",
  requireAuth,
  requireRole("super_admin", "program_admin", "central_exam_coordinator"),
  async (req, res) => {
    const programId = Number(req.query["programId"]);
    if (!programId) { res.status(400).json({ error: "programId required" }); return; }

    try {
      const filters = parseRankingFilters(req.query as Record<string, any>);
      const { scores, allSpecs, filteredSpecs, candMap } = await loadFilteredRankingContext(
        programId,
        Boolean((req as any).isMockMode),
        filters
      );

      const units = await readDb.select().from(unitsTable);
      const unitMap = new Map(units.map((u) => [u.id, u.name]));
      const specNameMap = new Map(allSpecs.map((s) => [s.id, s.name]));

      const wb = XLSX.utils.book_new();
      const consolidatedRows: Record<string, any>[] = [];
      const hasAnyNarrowingFilter = Boolean(
        filters.vivaStatusFilter || filters.statusFilter || filters.searchQuery || filters.examFilter
      );

      // Generate separate rank sheets for each specialization
      for (const spec of filteredSpecs) {
        const specCandidates = scores.filter((s) => {
          if (s.specialityScores[spec.id] === undefined) return false;
          const vivaStatus = s.specialityVivaStatus[spec.id] ?? "complete";
          return matchesVivaStatusFilter(vivaStatus, filters.vivaStatusFilter);
        });

        // Sort graded candidates first by rank/total DESC, then pending viva candidates
        specCandidates.sort((a, b) => {
          const pendA = a.specialityVivaStatus[spec.id] === "pending" ? 1 : 0;
          const pendB = b.specialityVivaStatus[spec.id] === "pending" ? 1 : 0;
          if (pendA !== pendB) return pendA - pendB;
          const scoreA = a.specialityScores[spec.id] ?? 0;
          const scoreB = b.specialityScores[spec.id] ?? 0;
          if (scoreB !== scoreA) return scoreB - scoreA;
          return (a.specialityRanks[spec.id] ?? 9999) - (b.specialityRanks[spec.id] ?? 9999);
        });

        if (specCandidates.length === 0 && hasAnyNarrowingFilter && filteredSpecs.length > 1) {
          continue;
        }

        const specRows = specCandidates.map((s) => {
          const isPending = s.specialityVivaStatus[spec.id] === "pending";
          const rank = isPending ? "Pending" : (s.specialityRanks[spec.id] ?? "Pending");
          const totalScore = s.specialityScores[spec.id] ?? 0;
          const intScore = s.specialityInterviewScores[spec.id] ?? 0;
          const specMcq = s.specialityMcqScores?.[spec.id] ?? s.mcqScore;
          const specMcqParts = s.specialityMcqParts?.[spec.id];
          const rubric = getSpecialityRubric(spec.name);
          const cand = candMap.get(s.candidateId);
          const otherSpecs = s.preferenceSpecIds
            .filter((id) => id !== spec.id)
            .map((id) => specNameMap.get(id))
            .filter(Boolean)
            .join(", ");

          const mcqCols: Record<string, any> = rubric.hasSplitMcq
            ? {
                "Common MCQ (/25)": specMcqParts?.commonScore != null ? Number(specMcqParts.commonScore.toFixed(1)) : "—",
                "Spec MCQ (/15)": specMcqParts?.specialityPartScore != null ? Number(specMcqParts.specialityPartScore.toFixed(1)) : "—",
              }
            : {
                [`MCQ (/${rubric.mcqMax})`]: Number(specMcq.toFixed(1)),
              };

          const row = {
            "Rank": rank,
            "Application No": s.candidateCode,
            "Student Name": s.fullName,
            "Speciality": spec.name,
            "Other Applied Specialities": otherSpecs || "—",
            ...mcqCols,
            [`Doctor Viva (/${rubric.vivaMax})`]: isPending ? "Pending" : Number(intScore.toFixed(1)),
            "Mind Matters (/10)": Number(s.psychometricScore.toFixed(1)),
            "Total (/110)": Number(totalScore.toFixed(2)),
            "Status": cand?.status || "approved",
            "Allocated Unit": cand?.unitId ? (unitMap.get(cand.unitId) || "—") : "—",
          };
          consolidatedRows.push({
            "Rank": rank,
            "Application No": s.candidateCode,
            "Student Name": s.fullName,
            "Speciality": spec.name,
            "Other Applied Specialities": otherSpecs || "—",
            "Common MCQ (/25)": rubric.hasSplitMcq
              ? (specMcqParts?.commonScore != null ? Number(specMcqParts.commonScore.toFixed(1)) : "—")
              : (rubric.mcqMax === 25 ? Number(specMcq.toFixed(1)) : "—"),
            "Spec MCQ (/15)": rubric.hasSplitMcq
              ? (specMcqParts?.specialityPartScore != null ? Number(specMcqParts.specialityPartScore.toFixed(1)) : "—")
              : "—",
            "MCQ Total": Number(specMcq.toFixed(1)),
            "MCQ Max": rubric.mcqMax,
            "Doctor Viva": isPending ? "Pending" : Number(intScore.toFixed(1)),
            "Viva Max": rubric.vivaMax,
            "Mind Matters (/10)": Number(s.psychometricScore.toFixed(1)),
            "Total (/110)": Number(totalScore.toFixed(2)),
            "Status": cand?.status || "approved",
            "Allocated Unit": cand?.unitId ? (unitMap.get(cand.unitId) || "—") : "—",
          });
          return row;
        });

        const sheetName = spec.name.replace(/[\\/?*\[\]:]/g, "").substring(0, 30);
        const wsSpec = buildStyledSheet(
          specRows.length > 0 ? specRows : [{ "Message": "No candidates matched the active filters" }],
          "0B4A8F"
        );
        XLSX.utils.book_append_sheet(wb, wsSpec, sheetName);
      }

      if (!filters.specFilter && consolidatedRows.length > 0) {
        const wsAll = buildStyledSheet(consolidatedRows, "1E293B");
        XLSX.utils.book_append_sheet(wb, wsAll, "Consolidated Merit List");
      }

      if (wb.SheetNames.length === 0) {
        const wsEmpty = buildStyledSheet([{ "Message": "No candidates matched the active filters" }], "0B4A8F");
        XLSX.utils.book_append_sheet(wb, wsEmpty, "Rankings");
      }

      const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx", cellStyles: true });

      const now = new Date();
      const YYYY = now.getFullYear();
      const MM = String(now.getMonth() + 1).padStart(2, "0");
      const DD = String(now.getDate()).padStart(2, "0");
      const HH = String(now.getHours()).padStart(2, "0");
      const mm = String(now.getMinutes()).padStart(2, "0");
      const timestamp = `${YYYY}${MM}${DD}_${HH}${mm}`;
      const filename = `Rankings_${timestamp}.xlsx`;

      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.send(buf);
    } catch (e) {
      res.status(500).json({ error: String(e) });
    }
  }
);

// GET /rankings/export-pdf — Export official speciality-wise Merit Rank Sheet PDF
router.get(
  "/rankings/export-pdf",
  requireAuth,
  requireRole("super_admin", "program_admin", "central_exam_coordinator"),
  async (req, res) => {
    const programId = Number(req.query["programId"]);
    if (!programId) { res.status(400).json({ error: "programId required" }); return; }

    try {
      const filters = parseRankingFilters(req.query as Record<string, any>);
      const [programRows, units, context] = await Promise.all([
        readDb.select().from(programsTable).where(eq(programsTable.id, programId)),
        readDb.select().from(unitsTable),
        loadFilteredRankingContext(programId, Boolean((req as any).isMockMode), filters),
      ]);
      const program = programRows[0];
      const { scores, allSpecs, filteredSpecs, candMap } = context;
      const candIds = scores.map((s) => s.candidateId);
      const submissions = candIds.length > 0
        ? await readDb.select().from(applicationSubmissionsTable).where(inArray(applicationSubmissionsTable.candidateId, candIds))
        : [];

      const subByCand = new Map(submissions.filter((s) => s.candidateId).map((s) => [s.candidateId!, s]));
      const unitMap = new Map(units.map((u) => [u.id, u.name]));
      const specNameMap = new Map(allSpecs.map((s) => [s.id, s.name]));

      const groups: SpecialityRankSheetGroup[] = filteredSpecs
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((spec) => {
          const specCandidates = scores.filter((s) => {
            if (s.specialityScores[spec.id] === undefined) return false;
            const vivaStatus = s.specialityVivaStatus[spec.id] ?? "complete";
            return matchesVivaStatusFilter(vivaStatus, filters.vivaStatusFilter);
          });
          specCandidates.sort((a, b) => {
            const pendA = a.specialityVivaStatus[spec.id] === "pending" ? 1 : 0;
            const pendB = b.specialityVivaStatus[spec.id] === "pending" ? 1 : 0;
            if (pendA !== pendB) return pendA - pendB;
            const scoreA = a.specialityScores[spec.id] ?? 0;
            const scoreB = b.specialityScores[spec.id] ?? 0;
            if (scoreB !== scoreA) return scoreB - scoreA;
            return (a.specialityRanks[spec.id] ?? 9999) - (b.specialityRanks[spec.id] ?? 9999);
          });

          return {
            specialityId: spec.id,
            specialityName: spec.name,
            specialityCode: spec.code,
            rows: specCandidates.map((s) => {
              const isPending = s.specialityVivaStatus[spec.id] === "pending";
              const cand = candMap.get(s.candidateId);
              const sub = subByCand.get(s.candidateId);
              const qual = [sub?.pgQualifications || cand?.qualification, sub?.degree].filter(Boolean).join(" · ") || null;
              const otherSpecs = s.preferenceSpecIds
                .filter((id) => id !== spec.id)
                .map((id) => specNameMap.get(id))
                .filter((n): n is string => Boolean(n));

              const parts = s.specialityMcqParts?.[spec.id];
              return {
                rank: isPending ? null : (s.specialityRanks[spec.id] ?? null),
                candidateCode: s.candidateCode,
                fullName: s.fullName,
                qualification: qual,
                otherSpecialities: otherSpecs,
                mcqScore: s.specialityMcqScores?.[spec.id] ?? s.mcqScore,
                mcqCommonScore: parts?.commonScore ?? null,
                mcqSpecPartScore: parts?.specialityPartScore ?? null,
                psychometricScore: s.psychometricScore,
                vivaScore: isPending ? null : (s.specialityInterviewScores[spec.id] ?? null),
                totalScore: s.specialityScores[spec.id] ?? null,
                status: cand?.status ?? "approved",
                unitName: cand?.unitId ? (unitMap.get(cand.unitId) ?? null) : null,
              };
            }),
          };
        })
        .filter((g) => g.rows.length > 0 || filteredSpecs.length === 1);

      const pdfBuffer = await generateRankSheetPdf({
        programName: program?.name || "Fellowship Program",
        academicSession: program?.academicYear || "2026",
        groups,
      });

      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="Merit_Rank_Sheet_${program?.code || programId}.pdf"`);
      res.send(pdfBuffer);
    } catch (e: any) {
      console.error("[rankings-export-pdf] error:", e);
      res.status(500).json({ error: e.message || "Failed to generate Rank Sheet PDF" });
    }
  }
);

export default router;
