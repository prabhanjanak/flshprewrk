import React, { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "./ui/card";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Badge } from "./ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import {
  Search, Download, FileSpreadsheet, Users, Award, Sparkles, Filter, Loader2
} from "lucide-react";
import { getSpecialityRubric, FELLOWSHIP_TOTAL_MAX } from "../lib/rubrics";

interface MarksBreakdownTabProps {
  toast: (opts: { title: string; description?: string; variant?: "default" | "destructive" }) => void;
  candidates: any[];
  specialities: { id: number; name: string; code: string }[];
  scores: any[];
  panels?: any[];
}

interface MarksRow {
  rowKey: string;
  candidateId: number;
  candidateCode: string;
  fullName: string;
  email: string;
  phone: string;
  specialityId: number | undefined;
  specialityName: string;
  segment: "Retina" | "Anterior";
  allSpecialitiesCount: number;
  mcq: number | null;
  mcqCommon: number | null;
  mcqSpecPart: number | null;
  hasSplitMcq: boolean;
  mcqMax: number;
  viva: number | null;
  vivaMax: number;
  mindMatters: number | null;
  total: number | null;
  evaluator: string;
  status: string;
  isAbsent?: boolean;
}

function getSpecialitySegment(name: string): "Retina" | "Anterior" {
  const lower = name.toLowerCase();
  if (lower.includes("retina") || lower.includes("vitreo")) return "Retina";
  return "Anterior";
}

function getSpecsList(c: any): string[] {
  if (!c.specializations) return [];
  if (Array.isArray(c.specializations)) return c.specializations.map(String).filter(Boolean);
  if (typeof c.specializations === "string") {
    const s = c.specializations.trim();
    if (s.startsWith("{") || s.startsWith("[")) {
      try {
        const parsed = JSON.parse(s.replace(/^{|}$/g, (m: string) => (m === "{" ? "[" : "]")));
        if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean);
      } catch {}
    }
    return s.split(",").map((x: string) => x.trim()).filter(Boolean);
  }
  return [];
}

export function MarksBreakdownTab({ toast, candidates, specialities, scores, panels = [] }: MarksBreakdownTabProps) {
  const [selectedSpec, setSelectedSpec] = useState<string>("all");
  const [segmentFilter, setSegmentFilter] = useState<"all" | "Retina" | "Anterior">("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "scored" | "pending">("all");
  const [search, setSearch] = useState("");
  const [exportingExcel, setExportingExcel] = useState(false);

  const mmPanelDoctorIds = useMemo(
    () => new Set(panels.filter((p) => p.isMindMatter).flatMap((p) => (p.members || []).map((m: any) => m.doctorId))),
    [panels]
  );

  const isMindMatterScore = (s: { doctorId: number; specialityId: number | null; isMindMatter?: boolean }) => {
    return Boolean(s.isMindMatter) || s.specialityId === null || s.specialityId === undefined || mmPanelDoctorIds.has(s.doctorId);
  };

  // Expand each active candidate into speciality-specific rows so Speciality & each Mark appear in separate columns
  const allRows: MarksRow[] = useMemo(() => {
    const out: MarksRow[] = [];
    for (const c of candidates) {
      if (c.status === "rejected") continue;

      const rowSpecialities: { specId: number | undefined; specName: string }[] = [];
      const addSpec = (specId?: number | null, fallbackName?: string | null) => {
        if (!specId && !fallbackName) return;
        const normFallback = fallbackName ? String(fallbackName).toLowerCase().replace(/[^a-z0-9]/g, "") : "";
        let specObj = specId ? specialities.find((s) => s.id === specId) : undefined;
        if (!specObj && normFallback) {
          specObj = specialities.find(
            (s) => s.name.toLowerCase().replace(/[^a-z0-9]/g, "") === normFallback
          );
          if (!specObj && (normFallback.includes("iol") || normFallback.includes("cataract"))) {
            specObj = specialities.find((s) => s.name.toLowerCase().includes("iol") || s.name.toLowerCase().includes("cataract"));
          } else if (!specObj && (normFallback.includes("oculo") || normFallback.includes("orbit"))) {
            specObj = specialities.find((s) => s.name.toLowerCase().includes("oculo"));
          } else if (!specObj && (normFallback.includes("pediatric") || normFallback.includes("paediatric"))) {
            specObj = specialities.find((s) => s.name.toLowerCase().includes("pediatric") || s.name.toLowerCase().includes("paediatric"));
          }
        }
        const resolvedId = specObj?.id ?? (specId || undefined);
        const resolvedName = specObj?.name ?? (fallbackName ? String(fallbackName) : "General");
        if (rowSpecialities.some((r) => (resolvedId && r.specId === resolvedId) || r.specName.toLowerCase() === resolvedName.toLowerCase())) {
          return;
        }
        rowSpecialities.push({ specId: resolvedId, specName: resolvedName });
      };

      (c.preferences || []).forEach((p: any) => addSpec(p.specialityId, p.specialityName));
      (c.applications || []).forEach((app: any) => addSpec(app.specialityId, app.specialityName));
      getSpecsList(c).forEach((nm) => addSpec(undefined, nm));

      const effectiveSpecs = rowSpecialities.length > 0 ? rowSpecialities : [{ specId: undefined, specName: "General" }];

      // Fallback overall MCQ (overridden per-speciality below if candidate_mcq_scores has a speciality entry)
      const fallbackMcq = c.mcqScore !== null && c.mcqScore !== undefined && c.mcqScore !== "" ? Number(c.mcqScore) : null;

      // Mind Matters (out of 10, evaluated once per candidate)
      const candMmScores = scores
        .filter((s) => s.candidateId === c.id && isMindMatterScore(s))
        .sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
      const mindMatters =
        candMmScores.length > 0
          ? Number(candMmScores[0].score)
          : c.psychometricScore !== null && c.psychometricScore !== undefined && c.psychometricScore !== ""
          ? Number(c.psychometricScore)
          : null;

      for (let i = 0; i < effectiveSpecs.length; i++) {
        const sp = effectiveSpecs[i]!;
        const rubric = getSpecialityRubric(sp.specName);
        const perSpecParts = sp.specId ? (c.mcqPartsBySpec?.[sp.specId] ?? c.mcqPartsBySpec?.[String(sp.specId)]) : undefined;
        const perSpecMcqRaw = sp.specId ? c.mcqScoresBySpec?.[sp.specId] ?? c.mcqScoresBySpec?.[String(sp.specId)] : undefined;
        const mcq = perSpecMcqRaw !== undefined && perSpecMcqRaw !== null ? Number(perSpecMcqRaw) : fallbackMcq;
        const mcqCommon = perSpecParts?.commonScore != null
          ? Number(perSpecParts.commonScore)
          : (rubric.mcqMax === 25 ? mcq : null);
        const mcqSpecPart = perSpecParts?.specialityPartScore != null ? Number(perSpecParts.specialityPartScore) : null;
        const candViva = sp.specId
          ? scores
              .filter(
                (s) =>
                  s.candidateId === c.id &&
                  !isMindMatterScore(s) &&
                  s.specialityId === sp.specId
              )
              .sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime())
          : [];

        const rawCandSpecScore = sp.specId
          ? (c.specialityScores?.[sp.specId] ?? c.specialityScores?.[String(sp.specId)])
          : undefined;
        const vivaFromCand =
          rawCandSpecScore != null
            ? Number(typeof rawCandSpecScore === "number" ? rawCandSpecScore : rawCandSpecScore?.score)
            : null;
        const viva = candViva.length > 0 ? Number(candViva[0].score) : vivaFromCand;
        const evaluator = candViva.length > 0 ? (candViva[0].doctorName || "Station Panel") : "Pending";

        const hasAny = mcq !== null || viva !== null || mindMatters !== null;
        const total = hasAny ? (mcq ?? 0) + (viva ?? 0) + (mindMatters ?? 0) : null;

        out.push({
          rowKey: `${c.id}-${sp.specId ?? i}`,
          candidateId: c.id,
          candidateCode: c.candidateCode || "—",
          fullName: c.fullName || "Candidate",
          email: c.email || "",
          phone: c.phone || "",
          specialityId: sp.specId,
          specialityName: sp.specName,
          segment: getSpecialitySegment(sp.specName),
          allSpecialitiesCount: effectiveSpecs.length,
          mcq,
          mcqCommon,
          mcqSpecPart,
          hasSplitMcq: rubric.hasSplitMcq,
          mcqMax: rubric.mcqMax,
          viva,
          vivaMax: rubric.vivaMax,
          mindMatters,
          total,
          evaluator,
          status: c.isAbsent ? "ABSENT" : (c.status || "pending"),
          isAbsent: Boolean(c.isAbsent),
        });
      }
    }
    return out;
  }, [candidates, specialities, scores, mmPanelDoctorIds]);

  const specCounts = useMemo(() => {
    const counts: Record<string, number> = { all: allRows.length };
    for (const sp of specialities) {
      counts[String(sp.id)] = allRows.filter((r) => r.specialityId === sp.id || r.specialityName.toLowerCase() === sp.name.toLowerCase()).length;
    }
    return counts;
  }, [allRows, specialities]);

  const filteredRows = useMemo(() => {
    return allRows
      .filter((r) => {
        if (selectedSpec !== "all") {
          const targetId = Number(selectedSpec);
          const targetSpecObj = specialities.find((s) => s.id === targetId);
          const matchById = r.specialityId === targetId;
          const matchByName = targetSpecObj && r.specialityName.toLowerCase() === targetSpecObj.name.toLowerCase();
          if (!matchById && !matchByName) return false;
        }
        if (segmentFilter !== "all" && r.segment !== segmentFilter) return false;
        if (statusFilter === "scored" && r.total === null) return false;
        if (statusFilter === "pending" && r.viva !== null && r.mcq !== null) return false;

        if (search.trim()) {
          const q = search.toLowerCase().trim();
          const match =
            r.fullName.toLowerCase().includes(q) ||
            r.candidateCode.toLowerCase().includes(q) ||
            r.specialityName.toLowerCase().includes(q) ||
            r.email.toLowerCase().includes(q);
          if (!match) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const ta = a.total ?? -1;
        const tb = b.total ?? -1;
        if (tb !== ta) return tb - ta;
        return a.fullName.localeCompare(b.fullName);
      });
  }, [allRows, selectedSpec, segmentFilter, statusFilter, search, specialities]);

  const handleExportExcel = async () => {
    setExportingExcel(true);
    try {
      const token = localStorage.getItem("fellowship_token");
      const params = new URLSearchParams();
      if (selectedSpec !== "all") params.set("specialityId", selectedSpec);
      if (segmentFilter !== "all") params.set("segment", segmentFilter);
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (search.trim()) params.set("search", search.trim());
      const qs = params.toString();
      const url = qs ? `/api/interviews/scores/export?${qs}` : `/api/interviews/scores/export`;
      const res = await fetch(url, {
        headers: { Authorization: token ? `Bearer ${token}` : "" },
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        throw new Error(errBody?.error || `Export failed (${res.status})`);
      }
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = blobUrl;
      const specLabel = selectedSpec !== "all" ? `_${specialities.find((s) => String(s.id) === selectedSpec)?.name?.replace(/\s+/g, "_") || selectedSpec}` : "";
      a.download = `SAV_Speciality_Marks${specLabel}_${new Date().toISOString().slice(0, 10)}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(blobUrl);
      toast({ title: "Marks Excel Downloaded", description: "Speciality & marks breakdown workbook exported." });
    } catch (e: any) {
      toast({ title: "Excel Export Failed", description: e.message || "Unable to export marksheet.", variant: "destructive" });
    } finally {
      setExportingExcel(false);
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      {/* Scoring Blueprint Summary Banner */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5">
        <Card className="border-slate-200 bg-white shadow-xs">
          <CardContent className="p-4">
            <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest block">MCQ Entrance</span>
            <p className="text-2xl font-black text-slate-900 font-mono mt-0.5">25 / 40 <span className="text-xs font-bold text-slate-500">Marks</span></p>
            <span className="text-[10px] font-semibold text-emerald-700">25 IOL/Phaco · 40 Others</span>
          </CardContent>
        </Card>
        <Card className="border-indigo-200 bg-indigo-50/40 shadow-xs">
          <CardContent className="p-4">
            <span className="text-[10px] font-black text-indigo-700 uppercase tracking-widest block">Specialty Viva</span>
            <p className="text-2xl font-black text-indigo-900 font-mono mt-0.5">75 / 60 <span className="text-xs font-bold text-indigo-600">Marks</span></p>
            <span className="text-[10px] font-semibold text-indigo-700">75 IOL/Phaco · 60 Others</span>
          </CardContent>
        </Card>
        <Card className="border-amber-200 bg-amber-50/40 shadow-xs">
          <CardContent className="p-4">
            <span className="text-[10px] font-black text-amber-800 uppercase tracking-widest block">Mind Matters</span>
            <p className="text-2xl font-black text-amber-900 font-mono mt-0.5">10 <span className="text-xs font-bold text-amber-700">Marks</span></p>
            <span className="text-[10px] font-semibold text-amber-800">Psychometry &amp; interview</span>
          </CardContent>
        </Card>
        <Card className="border-emerald-200 bg-emerald-50/50 shadow-xs">
          <CardContent className="p-4">
            <span className="text-[10px] font-black text-emerald-800 uppercase tracking-widest block">Grand Total</span>
            <p className="text-2xl font-black text-emerald-800 font-mono mt-0.5">{FELLOWSHIP_TOTAL_MAX} <span className="text-xs font-bold text-emerald-700">Marks</span></p>
            <span className="text-[10px] font-semibold text-emerald-700">40+60+10 or 25+75+10</span>
          </CardContent>
        </Card>
      </div>

      {/* Filters & Speciality Tabs */}
      <Card className="border-slate-200 bg-white shadow-xs rounded-2xl overflow-hidden">
        <CardContent className="p-4 md:p-5 space-y-4">
          <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <Input
                placeholder="Search by candidate name, code, or speciality..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-10 h-10 rounded-xl border-slate-200 text-xs font-medium"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <Select value={segmentFilter} onValueChange={(v: any) => setSegmentFilter(v)}>
                <SelectTrigger className="w-[215px] h-10 rounded-xl border-slate-200 text-xs font-bold">
                  <SelectValue placeholder="All Dates / Segments" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Dates (7th &amp; 8th Dec)</SelectItem>
                  <SelectItem value="Retina">7th Dec (07.12.2026 · Retina)</SelectItem>
                  <SelectItem value="Anterior">8th Dec (08.12.2026 · Anterior)</SelectItem>
                </SelectContent>
              </Select>

              <Select value={statusFilter} onValueChange={(v: any) => setStatusFilter(v)}>
                <SelectTrigger className="w-[165px] h-10 rounded-xl border-slate-200 text-xs font-bold">
                  <SelectValue placeholder="All Status" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Entries</SelectItem>
                  <SelectItem value="scored">With Marks</SelectItem>
                  <SelectItem value="pending">Pending Marks</SelectItem>
                </SelectContent>
              </Select>

              <Button
                onClick={handleExportExcel}
                disabled={exportingExcel}
                className="h-10 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs gap-1.5 shadow-sm cursor-pointer"
              >
                {exportingExcel ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                Export Marks Excel
              </Button>
            </div>
          </div>

          {specialities.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap pt-1 border-t border-slate-100">
              <Filter className="h-3.5 w-3.5 text-slate-400 mr-1" />
              <button
                type="button"
                onClick={() => setSelectedSpec("all")}
                className={`min-h-[34px] px-3 py-1 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                  selectedSpec === "all"
                    ? "bg-[#000080] text-white border-[#000080]"
                    : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                }`}
              >
                All Specialities ({specCounts.all ?? 0})
              </button>
              {specialities.map((sp) => (
                <button
                  key={sp.id}
                  type="button"
                  onClick={() => setSelectedSpec(String(sp.id))}
                  className={`min-h-[34px] px-3 py-1 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                    selectedSpec === String(sp.id)
                      ? "bg-orange-600 text-white border-orange-700"
                      : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                  }`}
                >
                  {sp.name} ({specCounts[String(sp.id)] ?? 0})
                </button>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Dedicated Marks Table — Speciality & Marks in Separate Columns */}
      <Card className="border-slate-200 bg-white shadow-xs rounded-2xl overflow-hidden">
        <CardHeader className="p-4 md:px-6 border-b border-slate-100 flex flex-row items-center justify-between">
          <div>
            <CardTitle className="text-base font-black text-slate-900 flex items-center gap-2">
              <Award className="h-4 w-4 text-orange-600" />
              Marks Register (Specialities &amp; Component Scores)
            </CardTitle>
            <CardDescription className="text-xs text-slate-500 mt-0.5">
              Showing {filteredRows.length} speciality entries across {new Set(filteredRows.map((r) => r.candidateId)).size} applicants
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {filteredRows.length === 0 ? (
            <div className="text-center py-16 space-y-2">
              <Users className="h-10 w-10 mx-auto text-slate-300" />
              <p className="text-sm font-bold text-slate-600">No marks records match the active filters</p>
            </div>
          ) : (
            (() => {
              const selectedSpecObj = selectedSpec !== "all" ? specialities.find((s) => String(s.id) === selectedSpec) : null;
              const selectedRubric = selectedSpecObj ? getSpecialityRubric(selectedSpecObj.name) : null;
              const showSplitColumns = Boolean(selectedRubric?.hasSplitMcq);
              return (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/90 text-[10px] font-black uppercase tracking-wider text-slate-600">
                    <th className="py-3.5 px-4 w-12 text-center">#</th>
                    <th className="py-3.5 px-4 w-28">Code</th>
                    <th className="py-3.5 px-4">Candidate Name</th>
                    <th className="py-3.5 px-4">Speciality</th>
                    {showSplitColumns ? (
                      <>
                        <th className="py-3.5 px-3 w-24 text-center">Common (/25)</th>
                        <th className="py-3.5 px-3 w-24 text-center">Spec (/15)</th>
                        <th className="py-3.5 px-4 w-28 text-center">Viva (/60)</th>
                      </>
                    ) : (
                      <>
                        <th className="py-3.5 px-4 w-28 text-center">
                          {selectedRubric ? `MCQ (/${selectedRubric.mcqMax})` : "MCQ"}
                        </th>
                        <th className="py-3.5 px-4 w-28 text-center">
                          {selectedRubric ? `Viva (/${selectedRubric.vivaMax})` : "Viva"}
                        </th>
                      </>
                    )}
                    <th className="py-3.5 px-4 w-32 text-center">Mind Matters (/10)</th>
                    <th className="py-3.5 px-4 w-28 text-center">Total (/{FELLOWSHIP_TOTAL_MAX})</th>
                    <th className="py-3.5 px-4 w-36 text-right">Viva Panel / Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-medium text-slate-700">
                  {filteredRows.map((row, idx) => (
                    <tr key={row.rowKey} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3.5 px-4 text-center font-mono text-slate-400">{idx + 1}</td>
                      <td className="py-3.5 px-4 font-mono font-bold text-[#000080]">
                        <span className="bg-slate-100 px-2 py-0.5 rounded border border-slate-200">
                          {row.candidateCode}
                        </span>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className={`font-bold text-sm ${row.isAbsent ? "text-slate-400 line-through" : "text-slate-900"}`}>{row.fullName}</p>
                          {row.isAbsent && (
                            <Badge className="bg-rose-100 text-rose-800 border border-rose-300 text-[9px] font-black uppercase px-1.5 py-0">
                              ABSENT
                            </Badge>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-400">{row.email || row.phone}</p>
                      </td>
                      <td className="py-3.5 px-4">
                        <Badge
                          variant="outline"
                          className="text-xs font-bold bg-indigo-50/80 border-indigo-200 text-indigo-800 px-2.5 py-0.5 rounded-lg"
                        >
                          {row.specialityName}
                        </Badge>
                      </td>
                      {showSplitColumns ? (
                        <>
                          <td className="py-3.5 px-3 text-center font-mono font-bold text-slate-900">
                            {row.mcqCommon !== null ? (
                              <>{row.mcqCommon.toFixed(1)}<span className="text-[10px] font-normal text-slate-400">/25</span></>
                            ) : <span className="text-slate-300">—</span>}
                          </td>
                          <td className="py-3.5 px-3 text-center font-mono font-bold text-slate-900">
                            {row.mcqSpecPart !== null ? (
                              <>{row.mcqSpecPart.toFixed(1)}<span className="text-[10px] font-normal text-slate-400">/15</span></>
                            ) : <span className="text-slate-300">—</span>}
                          </td>
                        </>
                      ) : (
                        <td className="py-3.5 px-4 text-center font-mono font-bold text-slate-900">
                          {row.mcq !== null ? (
                            <div className="flex flex-col items-center">
                              <span>
                                {row.mcq.toFixed(1)}
                                <span className="text-[10px] font-normal text-slate-400">/{row.mcqMax}</span>
                              </span>
                              {row.hasSplitMcq && (row.mcqCommon !== null || row.mcqSpecPart !== null) && (
                                <span className="text-[9px] font-semibold text-slate-500">
                                  ({row.mcqCommon ?? 0} + {row.mcqSpecPart ?? 0})
                                </span>
                              )}
                            </div>
                          ) : <span className="text-slate-300">—</span>}
                        </td>
                      )}
                      <td className="py-3.5 px-4 text-center font-mono font-bold">
                        {row.viva !== null ? (
                          <span className="px-2.5 py-1 rounded-md bg-indigo-50 text-indigo-800 border border-indigo-200">
                            {row.viva.toFixed(1)}<span className="text-[10px] font-normal text-indigo-500">/{row.vivaMax}</span>
                          </span>
                        ) : (
                          <Badge variant="outline" className="text-[10px] text-slate-400 border-slate-200">
                            Pending
                          </Badge>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-center font-mono font-bold">
                        {row.mindMatters !== null ? (
                          <span className="px-2.5 py-1 rounded-md bg-amber-50 text-amber-800 border border-amber-200">
                            {row.mindMatters.toFixed(1)}
                          </span>
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-center">
                        {row.isAbsent ? (
                          <Badge className="bg-rose-100 text-rose-800 border border-rose-300 font-black text-[10px] uppercase px-2 py-0.5">
                            ABSENT
                          </Badge>
                        ) : row.total !== null ? (
                          <Badge className="bg-slate-900 text-white font-mono font-black text-xs px-2.5 py-1">
                            {row.total.toFixed(1)}
                          </Badge>
                        ) : (
                          <span className="text-slate-300 font-mono">—</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <p className="text-[11px] font-bold text-slate-700 truncate max-w-[140px] ml-auto">{row.evaluator}</p>
                        <p className="text-[10px] uppercase tracking-wider text-slate-400">{row.status}</p>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
              );
            })()
          )}
        </CardContent>
      </Card>
    </div>
  );
}
