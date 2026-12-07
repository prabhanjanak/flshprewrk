import React, { useState, useEffect, useMemo, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { useAuth } from "../contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "./ui/card";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Badge } from "./ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import {
  Sparkles, Search, Check, Save, RotateCcw, Download,
  AlertCircle, CheckCircle2, Filter, Users, FileSpreadsheet,
  ArrowUpDown, Hash, HelpCircle, Loader2, UserX, UserCheck, GitMerge
} from "lucide-react";

import { getSpecialityRubric } from "../lib/rubrics";
import { DuplicateMergeDialog, type DuplicateDetectionResponse } from "./DuplicateMergeDialog";

interface Candidate {
  id: number;
  candidateCode: string;
  fullName: string;
  email?: string;
  phone?: string;
  status: string;
  isAbsent?: boolean;
  absentReason?: string | null;
  mcqScore?: number | string | null;
  mcqScoresBySpec?: Record<number, number>;
  mcqPartsBySpec?: Record<number, { commonScore: number | null; specialityPartScore: number | null; score: number }>;
  psychometricScore?: number | string | null;
  specializations?: string[];
  applications?: any[];
  preferences?: any[];
}

function canonicalSpecKey(raw: string): string {
  const n = raw.toLowerCase().trim();
  if (n === "iol" || n === "iol fellowship" || n.includes("cataract & iol") || n.includes("cataract and iol") || /\biol\b/.test(n)) return "iol";
  if (n.includes("oculo") || n.includes("orbit")) return "oculoplasty";
  if (n.includes("pediatric") || n.includes("paediatric")) return "pediatricophthalmology";
  if (n.includes("vitreo")) return "vitreoretina";
  if (n.includes("medical retina")) return "medicalretina";
  if (n.includes("phaco") || n.includes("refractive")) return "phacorefractive";
  if (n.includes("glaucoma")) return "glaucoma";
  if (n.includes("cornea")) return "cornea";
  return n.replace(/[^a-z0-9]/g, "");
}

function canonicalSpecDisplay(raw: string): string {
  const k = canonicalSpecKey(raw);
  const map: Record<string, string> = {
    iol: "IOL",
    oculoplasty: "Oculoplasty",
    pediatricophthalmology: "Pediatric Ophthalmology",
    vitreoretina: "Vitreo Retina",
    medicalretina: "Medical Retina",
    phacorefractive: "Phaco Refractive",
    glaucoma: "Glaucoma",
    cornea: "Cornea",
  };
  return map[k] ?? raw.trim();
}

interface McqMarksTabProps {
  toast: (opts: { title: string; description?: string; variant?: "default" | "destructive" }) => void;
  qc: ReturnType<typeof useQueryClient>;
  candidates: Candidate[];
  specialities: { id: number; name: string; code: string }[];
}

export function McqMarksTab({ toast, qc, candidates, specialities }: McqMarksTabProps) {
  const { user } = useAuth();
  const isSuperAdmin = user?.role === "super_admin";
  const canMergeDuplicates = ["super_admin", "program_admin", "central_exam_coordinator"].includes(user?.role || "");
  const [mergeOpen, setMergeOpen] = useState(false);

  const { data: dupData } = useQuery<DuplicateDetectionResponse>({
    queryKey: ["candidate-duplicates"],
    queryFn: () => api.get<DuplicateDetectionResponse>("/candidates/duplicates"),
    enabled: canMergeDuplicates,
    staleTime: 30_000,
  });
  // Keyed as `${candidateId}:${specialityId ?? "default"}`
  const [marks, setMarks] = useState<Record<string, string>>({});
  const [splitMarks, setSplitMarks] = useState<Record<string, { common: string; specPart: string }>>({});
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  const [justSaved, setJustSaved] = useState<Set<string>>(new Set());

  const makeKey = (candidateId: number, specId: number | null) =>
    `${candidateId}:${specId ?? "default"}`;
  const parseKey = (key: string): { candidateId: number; specialityId: number | null } => {
    const [cidStr, sidStr] = key.split(":");
    return {
      candidateId: Number(cidStr),
      specialityId: sidStr && sidStr !== "default" ? Number(sidStr) : null,
    };
  };

  // Search & Filters
  const [search, setSearch] = useState("");
  const [selectedSpec, setSelectedSpec] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "missing" | "entered" | "absent">("all");
  const [sortBy, setSortBy] = useState<"code" | "name" | "score">("code");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("asc");

  // Deduplicated canonical specialities list (matching DB IDs so each speciality saves independently)
  const canonicalSpecialities = useMemo(() => {
    const seen = new Set<string>();
    const out: { id: number; name: string; code: string }[] = [];
    for (const sp of specialities) {
      const k = canonicalSpecKey(sp.name);
      if (!seen.has(k)) {
        seen.add(k);
        out.push({ ...sp, name: canonicalSpecDisplay(sp.name) });
      }
    }
    return out;
  }, [specialities]);

  const activeSpecObj = useMemo(
    () => (selectedSpec !== "all" ? canonicalSpecialities.find((s) => s.name === selectedSpec) ?? null : null),
    [selectedSpec, canonicalSpecialities]
  );
  const activeRubric = activeSpecObj ? getSpecialityRubric(activeSpecObj.name) : null;

  const getCandidateSpecEntries = (c: Candidate): { specId: number | null; specName: string; mcqMax: number; hasSplitMcq: boolean }[] => {
    const byKey = new Map<string, { specId: number | null; specName: string; mcqMax: number; hasSplitMcq: boolean }>();
    const pushSpec = (specId?: number | null, rawName?: string | null) => {
      const cleanName = rawName ? canonicalSpecDisplay(rawName) : "";
      const key = cleanName ? canonicalSpecKey(cleanName) : (specId ? `id:${specId}` : "");
      if (!key || byKey.has(key)) return;
      const matchedSpec = canonicalSpecialities.find((sp) => canonicalSpecKey(sp.name) === key)
        ?? (specId ? specialities.find((sp) => sp.id === specId) : undefined);
      const finalName = matchedSpec?.name ?? cleanName;
      const finalId = matchedSpec?.id ?? (specId || null);
      const rubric = getSpecialityRubric(finalName);
      byKey.set(key, {
        specId: finalId,
        specName: finalName,
        mcqMax: rubric.mcqMax,
        hasSplitMcq: rubric.hasSplitMcq,
      });
    };
    if (c.preferences && Array.isArray(c.preferences)) {
      c.preferences.forEach((p: any) => {
        const sp = specialities.find((s) => s.id === p.specialityId);
        pushSpec(p.specialityId, p.specialityName ?? sp?.name);
      });
    }
    if (c.applications && Array.isArray(c.applications)) {
      c.applications.forEach((a: any) => {
        const sp = specialities.find((s) => s.id === a.specialityId);
        pushSpec(a.specialityId, a.specialityName ?? sp?.name);
      });
    }
    if (c.specializations && Array.isArray(c.specializations)) {
      c.specializations.forEach((s) => s && pushSpec(null, s));
    }
    if (byKey.size === 0) {
      return [{ specId: null, specName: "General", mcqMax: 40, hasSplitMcq: false }];
    }
    return Array.from(byKey.values());
  };

  const getCandidateSpecs = (c: Candidate): string[] =>
    getCandidateSpecEntries(c).map((e) => e.specName);

  const matchesSpecialityName = (c: Candidate, specName: string): boolean => {
    const targetKey = canonicalSpecKey(specName);
    return getCandidateSpecs(c).some((s) => canonicalSpecKey(s) === targetKey);
  };

  const toggleAbsentMutation = useMutation({
    mutationFn: async ({ candidateId, isAbsent }: { candidateId: number; isAbsent: boolean }) => {
      return api.patch<{ success: boolean; isAbsent: boolean }>(`/candidates/${candidateId}/absent`, {
        isAbsent,
        reason: isAbsent ? "Marked Absent during Examination / Roll Call" : undefined,
      });
    },
    onSuccess: (res) => {
      toast({
        title: res.isAbsent ? "Candidate Marked Absent" : "Candidate Restored to Present",
        description: res.isAbsent
          ? "Marks entry disabled for this absent candidate across portals."
          : "Candidate is marked Present and eligible for evaluation.",
      });
      qc.invalidateQueries({ queryKey: ["candidates"] });
      qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
      qc.invalidateQueries({ queryKey: ["doctor-assignments"] });
      qc.invalidateQueries({ queryKey: ["rankings"] });
    },
    onError: (err: any) => {
      toast({
        title: "Failed to Update Attendance",
        description: err?.response?.data?.error || err?.message || "Permission denied.",
        variant: "destructive",
      });
    },
  });

  // Input refs for keyboard navigation (Tab/Enter moves to next row)
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  // Initialize local per-speciality marks whenever candidates/specialities change
  useEffect(() => {
    setMarks((prev) => {
      const next = { ...prev };
      for (const c of candidates) {
        const fallback = c.mcqScore !== null && c.mcqScore !== undefined && c.mcqScore !== ""
          ? String(c.mcqScore)
          : "";
        const entries = getCandidateSpecEntries(c);
        for (const ent of entries) {
          const k = makeKey(c.id, ent.specId);
          if (!dirty.has(k)) {
            const perSpecVal = ent.specId != null ? c.mcqScoresBySpec?.[ent.specId] : undefined;
            next[k] = perSpecVal !== undefined && perSpecVal !== null
              ? String(perSpecVal)
              : fallback;
          }
        }
      }
      return next;
    });
    setSplitMarks((prev) => {
      const next = { ...prev };
      for (const c of candidates) {
        const entries = getCandidateSpecEntries(c);
        for (const ent of entries) {
          if (!ent.hasSplitMcq) continue;
          const k = makeKey(c.id, ent.specId);
          if (!dirty.has(k)) {
            const parts = ent.specId != null ? c.mcqPartsBySpec?.[ent.specId] : undefined;
            next[k] = {
              common: parts?.commonScore != null ? String(parts.commonScore) : "",
              specPart: parts?.specialityPartScore != null ? String(parts.specialityPartScore) : "",
            };
          }
        }
      }
      return next;
    });
  }, [candidates, canonicalSpecialities, dirty]);

  // Batch save mutation
  const batchSaveMutation = useMutation({
    mutationFn: async (updates: Array<{ candidateId: number; specialityId?: number | null; mcqScore?: number | null; commonScore?: number | null; specialityPartScore?: number | null }>) => {
      return api.post<{ success: boolean; updatedCount: number }>("/candidates/batch-mcq-marks", { updates });
    },
    onSuccess: (data, variables) => {
      const savedKeys = new Set(variables.map((v) => makeKey(v.candidateId, v.specialityId ?? null)));
      setDirty((prev) => {
        const next = new Set(prev);
        savedKeys.forEach((k) => next.delete(k));
        return next;
      });
      setJustSaved((prev) => {
        const next = new Set(prev);
        savedKeys.forEach((k) => next.add(k));
        return next;
      });

      toast({
        title: "MCQ Marks Saved",
        description: `Successfully updated written MCQ marks for ${data.updatedCount ?? variables.length} entry/entries.`,
      });

      qc.invalidateQueries({ queryKey: ["candidates"] });
      qc.invalidateQueries({ queryKey: ["interview-scores"] });
      qc.invalidateQueries({ queryKey: ["rankings"] });
      qc.invalidateQueries({ queryKey: ["doctor-stats"] });
      qc.invalidateQueries({ queryKey: ["doctor-assignments"] });
    },
    onError: (err: Error) => {
      toast({
        title: "Failed to Save Marks",
        description: err.message || "An unexpected error occurred while saving marks.",
        variant: "destructive",
      });
    },
  });

  // Handle single mark change
  const handleMarkChange = (key: string, val: string) => {
    setMarks((prev) => ({ ...prev, [key]: val }));
    setDirty((prev) => new Set(prev).add(key));
    setJustSaved((prev) => {
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  };

  // Handle split MCQ change (Common /25 + Spec /15)
  const handleSplitMarkChange = (key: string, field: "common" | "specPart", val: string) => {
    setSplitMarks((prev) => {
      const cur = prev[key] || { common: "", specPart: "" };
      const updated = { ...cur, [field]: val };
      const cNum = updated.common.trim() !== "" ? parseFloat(updated.common) : NaN;
      const sNum = updated.specPart.trim() !== "" ? parseFloat(updated.specPart) : NaN;
      if (updated.common.trim() === "" && updated.specPart.trim() === "") {
        setMarks((m) => ({ ...m, [key]: "" }));
      } else {
        const sum = (isNaN(cNum) ? 0 : cNum) + (isNaN(sNum) ? 0 : sNum);
        setMarks((m) => ({ ...m, [key]: String(Math.round(sum * 10) / 10) }));
      }
      return { ...prev, [key]: updated };
    });
    setDirty((prev) => new Set(prev).add(key));
    setJustSaved((prev) => {
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  };

  const getRubricForKey = (key: string) => {
    const { candidateId, specialityId } = parseKey(key);
    if (specialityId) {
      const sp = specialities.find((s) => s.id === specialityId);
      if (sp) return getSpecialityRubric(sp.name);
    }
    const cand = candidates.find((c) => c.id === candidateId);
    if (cand) {
      const entries = getCandidateSpecEntries(cand);
      if (entries.length === 1) return getSpecialityRubric(entries[0]!.specName);
    }
    return getSpecialityRubric(null);
  };

  const buildUpdatePayloadForKey = (key: string): { ok: true; payload: { candidateId: number; specialityId?: number | null; mcqScore?: number | null; commonScore?: number | null; specialityPartScore?: number | null } } | { ok: false; error: string } => {
    const { candidateId, specialityId } = parseKey(key);
    const rubric = getRubricForKey(key);
    if (rubric.hasSplitMcq) {
      const sp = splitMarks[key] || { common: "", specPart: "" };
      let cNum: number | null = null;
      let pNum: number | null = null;
      if (sp.common.trim() !== "") {
        const parsed = parseFloat(sp.common);
        if (isNaN(parsed) || parsed < 0 || parsed > 25) {
          return { ok: false, error: "Common MCQ score must be between 0 and 25 marks." };
        }
        cNum = Math.round(parsed * 10) / 10;
      }
      if (sp.specPart.trim() !== "") {
        const parsed = parseFloat(sp.specPart);
        if (isNaN(parsed) || parsed < 0 || parsed > 15) {
          return { ok: false, error: "Speciality MCQ score must be between 0 and 15 marks." };
        }
        pNum = Math.round(parsed * 10) / 10;
      }
      const total = cNum === null && pNum === null ? null : Math.round(((cNum ?? 0) + (pNum ?? 0)) * 10) / 10;
      return { ok: true, payload: { candidateId, specialityId, mcqScore: total, commonScore: cNum, specialityPartScore: pNum } };
    }

    const maxAllowed = rubric.mcqMax;
    const rawVal = marks[key]?.trim() ?? "";
    let scoreNum: number | null = null;
    if (rawVal !== "") {
      const parsed = parseFloat(rawVal);
      if (isNaN(parsed) || parsed < 0 || parsed > maxAllowed) {
        return { ok: false, error: `MCQ score must be between 0 and ${maxAllowed} marks (no negative marking).` };
      }
      scoreNum = Math.round(parsed * 10) / 10;
    }
    return { ok: true, payload: { candidateId, specialityId, mcqScore: scoreNum } };
  };

  // Save single mark cell
  const handleSaveSingle = (key: string) => {
    const built = buildUpdatePayloadForKey(key);
    if (!built.ok) {
      toast({ title: "Invalid Score", description: built.error, variant: "destructive" });
      return;
    }
    batchSaveMutation.mutate([built.payload]);
  };

  // Save all dirty marks
  const handleSaveAll = () => {
    if (dirty.size === 0) return;

    const updates: Array<{ candidateId: number; specialityId?: number | null; mcqScore?: number | null; commonScore?: number | null; specialityPartScore?: number | null }> = [];
    for (const k of Array.from(dirty)) {
      const built = buildUpdatePayloadForKey(k);
      if (!built.ok) {
        const { candidateId } = parseKey(k);
        const cand = candidates.find((c) => c.id === candidateId);
        toast({
          title: "Invalid Score Detected",
          description: `${cand?.fullName || `Candidate #${candidateId}`}: ${built.error}`,
          variant: "destructive",
        });
        return;
      }
      updates.push(built.payload);
    }

    if (updates.length > 0) {
      batchSaveMutation.mutate(updates);
    }
  };

  // Count per speciality for separate tabs
  const specCounts = useMemo(() => {
    const active = candidates.filter((c) => c.status !== "rejected");
    const counts: Record<string, number> = { all: active.length };
    for (const sp of canonicalSpecialities) {
      counts[sp.name] = active.filter((c) => matchesSpecialityName(c, sp.name)).length;
    }
    return counts;
  }, [candidates, canonicalSpecialities]);

  // Primary mark key for a candidate in the active view
  const getPrimaryKey = (c: Candidate): string => {
    if (activeSpecObj) return makeKey(c.id, activeSpecObj.id);
    const first = getCandidateSpecEntries(c)[0];
    return makeKey(c.id, first?.specId ?? null);
  };

  const getCandidateHasEnteredMark = (c: Candidate): boolean => {
    if (activeSpecObj) {
      const v = marks[makeKey(c.id, activeSpecObj.id)];
      return v !== undefined && v !== null && v.trim() !== "";
    }
    return getCandidateSpecEntries(c).some((ent) => {
      const v = marks[makeKey(c.id, ent.specId)];
      return v !== undefined && v !== null && v.trim() !== "";
    });
  };

  // Filtered and sorted candidate list
  const filteredList = useMemo(() => {
    return candidates
      .filter((c) => {
        if (c.status === "rejected") return false;

        if (search) {
          const q = search.toLowerCase();
          const matchName = c.fullName?.toLowerCase().includes(q);
          const matchCode = c.candidateCode?.toLowerCase().includes(q);
          const matchEmail = c.email?.toLowerCase().includes(q);
          if (!matchName && !matchCode && !matchEmail) return false;
        }

        if (selectedSpec !== "all" && !matchesSpecialityName(c, selectedSpec)) {
          return false;
        }

        const hasScore = getCandidateHasEnteredMark(c);
        if (statusFilter === "absent" && !c.isAbsent) return false;
        if (statusFilter === "missing" && (hasScore || c.isAbsent)) return false;
        if (statusFilter === "entered" && (!hasScore || c.isAbsent)) return false;

        return true;
      })
      .sort((a, b) => {
        let cmp = 0;
        if (sortBy === "code") {
          cmp = (a.candidateCode || "").localeCompare(b.candidateCode || "");
        } else if (sortBy === "name") {
          cmp = (a.fullName || "").localeCompare(b.fullName || "");
        } else if (sortBy === "score") {
          const sA = parseFloat(marks[getPrimaryKey(a)] || "-1");
          const sB = parseFloat(marks[getPrimaryKey(b)] || "-1");
          cmp = sA - sB;
        }
        return sortOrder === "asc" ? cmp : -cmp;
      });
  }, [candidates, search, selectedSpec, statusFilter, sortBy, sortOrder, marks, activeSpecObj, canonicalSpecialities]);

  // KPI Calculations (reflect active speciality tab or overall cohort)
  const stats = useMemo(() => {
    const scopeCandidates = candidates.filter(
      (c) => c.status !== "rejected" && (selectedSpec === "all" || matchesSpecialityName(c, selectedSpec))
    );
    const presentCandidates = scopeCandidates.filter((c) => !c.isAbsent);
    const absentCount = scopeCandidates.filter((c) => c.isAbsent).length;
    const total = scopeCandidates.length;
    let enteredCount = 0;
    let sumScore = 0;
    let highest = 0;

    presentCandidates.forEach((c) => {
      const val = marks[getPrimaryKey(c)];
      if (val !== undefined && val !== null && val.trim() !== "") {
        const num = parseFloat(val);
        if (!isNaN(num)) {
          enteredCount++;
          sumScore += num;
          if (num > highest) highest = num;
        }
      }
    });

    const pending = Math.max(0, presentCandidates.length - enteredCount);
    const avg = enteredCount > 0 ? (sumScore / enteredCount).toFixed(1) : "—";
    const pct = presentCandidates.length > 0 ? Math.round((enteredCount / presentCandidates.length) * 100) : 0;

    return { total, absentCount, enteredCount, pending, avg, highest: enteredCount > 0 ? highest.toFixed(1) : "—", pct };
  }, [candidates, marks, selectedSpec, activeSpecObj, canonicalSpecialities]);

  // Export to CSV
  const handleExportCsv = () => {
    const headers = ["Roll_No", "Candidate_Name", "Specialities", "Email", "Phone", "MCQ_Score", "MCQ_Max", "Status"];
    const rows = filteredList.map((c) => {
      const entries = activeSpecObj
        ? [{ specId: activeSpecObj.id, specName: activeSpecObj.name, mcqMax: getSpecialityRubric(activeSpecObj.name).mcqMax }]
        : getCandidateSpecEntries(c);
      const scoreSummary = entries
        .map((e) => {
          const val = marks[makeKey(c.id, e.specId)] ?? "";
          return entries.length > 1 ? `${e.specName}: ${val || "—"}` : val;
        })
        .join(" | ");
      const maxSummary = activeRubric ? String(activeRubric.mcqMax) : entries.map((e) => e.mcqMax).join("/");
      return [
        `"${c.candidateCode || ""}"`,
        `"${c.fullName || ""}"`,
        `"${getCandidateSpecs(c).join(", ")}"`,
        `"${c.email || ""}"`,
        `"${c.phone || ""}"`,
        `"${scoreSummary}"`,
        `"${maxSummary}"`,
        c.status,
      ];
    });

    const csvContent = "data:text/csv;charset=utf-8," + [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    const specSuffix = selectedSpec !== "all" ? `_${selectedSpec.replace(/[^a-zA-Z0-9]/g, "_")}` : "";
    link.setAttribute("download", `SAV_MCQ_Marks${specSuffix}_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Keyboard navigation between rows
  const handleKeyDown = (e: React.KeyboardEvent, index: number, key: string) => {
    if (e.key === "Enter" || e.key === "ArrowDown") {
      e.preventDefault();
      if (dirty.has(key)) {
        handleSaveSingle(key);
      }
      const nextCandidate = filteredList[index + 1];
      if (nextCandidate) {
        const nextKey = getPrimaryKey(nextCandidate);
        if (inputRefs.current[nextKey]) {
          inputRefs.current[nextKey]?.focus();
          inputRefs.current[nextKey]?.select();
        }
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prevCandidate = filteredList[index - 1];
      if (prevCandidate) {
        const prevKey = getPrimaryKey(prevCandidate);
        if (inputRefs.current[prevKey]) {
          inputRefs.current[prevKey]?.focus();
          inputRefs.current[prevKey]?.select();
        }
      }
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-500">

      {/* ── KPI METRICS CARDS ───────────────────────────────────────── */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3.5">
        <Card className="border-slate-200 bg-white shadow-xs">
          <CardContent className="p-4 space-y-1">
            <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest flex items-center gap-1.5">
              <Users className="h-3 w-3 text-slate-500" /> Total Applicants
            </span>
            <p className="text-2xl font-black text-slate-900 font-mono">{stats.total}</p>
            <span className="text-[10px] text-slate-400 font-semibold">
              Active cohort{stats.absentCount > 0 ? ` · ${stats.absentCount} Absent` : ""}
            </span>
          </CardContent>
        </Card>

        <Card className="border-emerald-200 bg-emerald-50/50 shadow-xs">
          <CardContent className="p-4 space-y-1">
            <span className="text-[10px] font-black text-emerald-800 uppercase tracking-widest flex items-center gap-1.5">
              <CheckCircle2 className="h-3 w-3 text-emerald-600" /> Marks Entered
            </span>
            <div className="flex items-baseline gap-2">
              <p className="text-2xl font-black text-emerald-700 font-mono">{stats.enteredCount}</p>
              <Badge className="bg-emerald-600 text-white text-[10px] font-bold px-1.5 py-0.5">{stats.pct}%</Badge>
            </div>
            <div className="w-full bg-emerald-200/60 rounded-full h-1 mt-1 overflow-hidden">
              <div className="bg-emerald-600 h-1 rounded-full transition-all duration-500" style={{ width: `${stats.pct}%` }} />
            </div>
          </CardContent>
        </Card>

        <Card className="border-amber-200 bg-amber-50/50 shadow-xs">
          <CardContent className="p-4 space-y-1">
            <span className="text-[10px] font-black text-amber-800 uppercase tracking-widest flex items-center gap-1.5">
              <AlertCircle className="h-3 w-3 text-amber-600" /> Pending Entry
            </span>
            <p className="text-2xl font-black text-amber-700 font-mono">{stats.pending}</p>
            <span className="text-[10px] text-amber-700/80 font-semibold">Requires marks entry</span>
          </CardContent>
        </Card>

        <Card className="border-indigo-200 bg-indigo-50/50 shadow-xs">
          <CardContent className="p-4 space-y-1">
            <span className="text-[10px] font-black text-indigo-800 uppercase tracking-widest flex items-center gap-1.5">
              <Sparkles className="h-3 w-3 text-indigo-600" /> Average MCQ
            </span>
            <p className="text-2xl font-black text-indigo-700 font-mono">{stats.avg}</p>
            <span className="text-[10px] text-indigo-600/80 font-semibold">
              {activeRubric ? `Out of ${activeRubric.mcqMax}.0 (${activeSpecObj?.name})` : "Out of 25 or 40 marks"}
            </span>
          </CardContent>
        </Card>

        <Card className="border-orange-200 bg-orange-50/50 shadow-xs">
          <CardContent className="p-4 space-y-1">
            <span className="text-[10px] font-black text-orange-800 uppercase tracking-widest flex items-center gap-1.5">
              <Hash className="h-3 w-3 text-orange-600" /> Highest Mark
            </span>
            <p className="text-2xl font-black text-orange-700 font-mono">{stats.highest}</p>
            <span className="text-[10px] text-orange-600/80 font-semibold">Top entrance score</span>
          </CardContent>
        </Card>
      </div>

      {/* ── TOOLBAR & CONTROLS ─────────────────────────────────────── */}
      <Card className="border-slate-200 bg-white shadow-xs rounded-2xl overflow-hidden">
        <CardContent className="p-4 md:p-5 space-y-4">
          <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3.5">
            {/* Search Input */}
            <div className="relative flex-1 min-w-[240px]">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <Input
                placeholder="Search candidate by name, roll no, or email..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-10 h-10 rounded-xl border-slate-200 font-medium text-xs focus:ring-orange-500"
              />
            </div>

            {/* Specialty Filter */}
            <Select value={selectedSpec} onValueChange={setSelectedSpec}>
              <SelectTrigger className="w-full md:w-[220px] h-10 rounded-xl border-slate-200 text-xs font-bold">
                <SelectValue placeholder="All Specialities" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Specialities</SelectItem>
                {canonicalSpecialities.map((s) => (
                  <SelectItem key={s.id} value={s.name}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {/* Status Filter */}
            <Select value={statusFilter} onValueChange={(v: any) => setStatusFilter(v)}>
              <SelectTrigger className="w-full md:w-[195px] h-10 rounded-xl border-slate-200 text-xs font-bold">
                <SelectValue placeholder="All Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Candidates</SelectItem>
                <SelectItem value="missing">Pending Entry ({stats.pending})</SelectItem>
                <SelectItem value="entered">Marks Entered ({stats.enteredCount})</SelectItem>
                <SelectItem value="absent">Marked Absent ({stats.absentCount})</SelectItem>
              </SelectContent>
            </Select>

            {/* Export & Save Buttons */}
            <div className="flex items-center gap-2 shrink-0">
              <Button
                variant="outline"
                size="sm"
                onClick={handleExportCsv}
                className="h-10 px-3.5 rounded-xl border-slate-200 text-slate-700 hover:bg-slate-50 font-bold text-xs gap-1.5"
                title="Download CSV for offline recording"
              >
                <Download className="h-3.5 w-3.5 text-slate-600" /> Export CSV
              </Button>

              <Button
                size="sm"
                onClick={handleSaveAll}
                disabled={dirty.size === 0 || batchSaveMutation.isPending}
                className={`h-10 px-5 rounded-xl font-bold text-xs gap-2 shadow-sm transition-all ${
                  dirty.size > 0
                    ? "bg-orange-600 hover:bg-orange-700 text-white animate-pulse"
                    : "bg-slate-150 text-slate-400 cursor-not-allowed"
                }`}
              >
                {batchSaveMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
                Save All {dirty.size > 0 ? `(${dirty.size})` : ""}
              </Button>
            </div>
          </div>

          {/* Separate Speciality List Tabs */}
          {specialities.length > 0 && (
            <div className="space-y-1.5">
              <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 block">
                Separate Speciality Lists (Click tab to view &amp; enter marks per speciality)
              </span>
              <div className="flex items-center gap-1.5 flex-wrap pb-1">
                <button
                  type="button"
                  onClick={() => setSelectedSpec("all")}
                  className={`min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-bold border transition-all flex items-center gap-1.5 cursor-pointer ${
                    selectedSpec === "all"
                      ? "bg-[#000080] text-white border-[#000080] shadow-xs"
                      : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                  }`}
                >
                  <span>All Applicants</span>
                  <span className={`px-1.5 py-0.5 rounded-md text-[10px] font-mono font-black ${selectedSpec === "all" ? "bg-white/20 text-white" : "bg-white text-slate-600"}`}>
                    {specCounts.all ?? 0}
                  </span>
                </button>
                {canonicalSpecialities.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setSelectedSpec(s.name)}
                    className={`min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-bold border transition-all flex items-center gap-1.5 cursor-pointer ${
                      selectedSpec === s.name
                        ? "bg-orange-600 text-white border-orange-700 shadow-xs"
                        : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                    }`}
                  >
                    <span>{s.name}</span>
                    <span className={`px-1.5 py-0.5 rounded-md text-[10px] font-mono font-black ${selectedSpec === s.name ? "bg-white/20 text-white" : "bg-white text-slate-600"}`}>
                      {specCounts[s.name] ?? 0}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Quick instructions bar */}
          <div className="p-3 bg-blue-50/70 border border-blue-200 rounded-xl flex items-center justify-between text-xs text-blue-900 font-medium">
            <div className="flex items-center gap-2">
              <span className="p-1 rounded bg-[#000080] text-white">
                <HelpCircle className="h-3.5 w-3.5" />
              </span>
              <span>
                {activeRubric ? (
                  <>
                    Enter <strong>{activeSpecObj?.name}</strong> MCQ score (<strong>0 – {activeRubric.mcqMax} marks</strong> · {activeRubric.mcqNote}). Separate speciality scores are stored independently.
                  </>
                ) : (
                  <>
                    Enter MCQ score per speciality: <strong>IOL &amp; Phaco Refractive max 25</strong>; <strong>VR, MR, Cornea, Glaucoma, Pediatric &amp; Oculoplasty max 40</strong>. Select a speciality tab above for focused single-column entry.
                  </>
                )}{" "}
                Press <kbd className="px-1.5 py-0.5 bg-white border border-blue-200 rounded text-[10px] font-mono font-bold text-slate-800">Enter</kbd> or <kbd className="px-1.5 py-0.5 bg-white border border-blue-200 rounded text-[10px] font-mono font-bold text-slate-800">↓ Down Arrow</kbd> to jump next.
              </span>
            </div>
            {dirty.size > 0 && (
              <Badge className="bg-amber-500 text-white font-black text-[10px]">
                {dirty.size} unsaved changes
              </Badge>
            )}
          </div>
        </CardContent>
      </Card>

      {canMergeDuplicates && (dupData?.groups?.length ?? 0) > 0 && (
        <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-2xl flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start sm:items-center gap-2.5 text-xs text-amber-900">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5 sm:mt-0" />
            <div>
              <span className="font-bold">
                {dupData!.groups.length} duplicate / extra roll number group{dupData!.groups.length === 1 ? "" : "s"} detected
              </span>{" "}
              <span className="text-amber-800">
                (e.g.{" "}
                {dupData!.groups
                  .slice(0, 2)
                  .map((g) => `${g.members[0]?.fullName} [${g.members.map((m) => m.candidateCode).join(", ")}]`)
                  .join("; ")}
                ). Safe Merge combines all entered MCQ/Viva marks before removing extra roll numbers.
              </span>
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            onClick={() => setMergeOpen(true)}
            className="h-8 px-3.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs gap-1.5 shrink-0 cursor-pointer"
          >
            <GitMerge className="w-3.5 h-3.5" />
            Review &amp; Safe Merge ({dupData!.groups.length})
          </Button>
        </div>
      )}

      {/* ── CANDIDATE MARKS ENTRY TABLE ────────────────────────────── */}
      <Card className="border-slate-200 bg-white shadow-xs rounded-2xl overflow-hidden">
        <CardHeader className="p-4 md:px-6 border-b border-slate-100 flex flex-row items-center justify-between">
          <div>
            <CardTitle className="text-base font-black text-slate-900 flex items-center gap-2">
              <FileSpreadsheet className="h-4 w-4 text-orange-600" />
              Written MCQ Marks List
            </CardTitle>
            <CardDescription className="text-xs text-slate-500 mt-0.5">
              Showing {filteredList.length} of {candidates.length} candidates
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {filteredList.length === 0 ? (
            <div className="text-center py-16 space-y-3">
              <Users className="h-10 w-10 mx-auto text-slate-300" />
              <p className="text-sm font-bold text-slate-600">No candidates found</p>
              <p className="text-xs text-slate-400">Try adjusting your search criteria or filter options.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-[10px] font-black uppercase tracking-wider text-slate-500">
                    <th className="py-3 px-4 w-12 text-center">#</th>
                    <th className="py-3 px-4 w-28">Roll No</th>
                    <th className="py-3 px-4">Candidate Name</th>
                    <th className="py-3 px-4">Applied Speciality</th>
                    {activeRubric?.hasSplitMcq ? (
                      <>
                        <th className="py-3 px-3 w-36 text-center">Common (/25)</th>
                        <th className="py-3 px-3 w-36 text-center">Spec (/15)</th>
                        <th className="py-3 px-3 w-24 text-center">MCQ (/40)</th>
                      </>
                    ) : (
                      <th className="py-3 px-4 min-w-[210px] text-center">
                        {activeRubric ? `MCQ Score (/${activeRubric.mcqMax})` : "MCQ Score (Per Speciality)"}
                      </th>
                    )}
                    <th className="py-3 px-4 w-32 text-center">Status</th>
                    <th className="py-3 px-4 w-24 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-medium text-slate-700">
                  {filteredList.map((c, idx) => {
                    const specEntries = activeSpecObj
                      ? [{ specId: activeSpecObj.id, specName: activeSpecObj.name, mcqMax: activeRubric!.mcqMax, hasSplitMcq: activeRubric!.hasSplitMcq }]
                      : getCandidateSpecEntries(c);
                    const rowKeys = specEntries.map((ent) => makeKey(c.id, ent.specId));
                    const isDirty = rowKeys.some((k) => dirty.has(k));
                    const wasJustSaved = !isDirty && rowKeys.some((k) => justSaved.has(k));
                    const allEntered = rowKeys.every((k) => {
                      const v = marks[k];
                      return v !== undefined && v.trim() !== "" && !isNaN(parseFloat(v));
                    });
                    const anyEntered = rowKeys.some((k) => {
                      const v = marks[k];
                      return v !== undefined && v.trim() !== "" && !isNaN(parseFloat(v));
                    });
                    const specs = getCandidateSpecs(c);

                    const saveCandidateDirtyKeys = () => {
                      const updates: Array<{ candidateId: number; specialityId?: number | null; mcqScore?: number | null; commonScore?: number | null; specialityPartScore?: number | null }> = [];
                      for (const k of rowKeys) {
                        if (!dirty.has(k)) continue;
                        const built = buildUpdatePayloadForKey(k);
                        if (!built.ok) {
                          toast({ title: "Invalid Score", description: built.error, variant: "destructive" });
                          return;
                        }
                        updates.push(built.payload);
                      }
                      if (updates.length > 0) batchSaveMutation.mutate(updates);
                    };

                    const singleSplitEnt = activeRubric?.hasSplitMcq ? specEntries[0]! : null;
                    const singleSplitKey = singleSplitEnt ? makeKey(c.id, singleSplitEnt.specId) : "";
                    const singleSplitVal = singleSplitKey ? (splitMarks[singleSplitKey] || { common: "", specPart: "" }) : { common: "", specPart: "" };
                    const splitCommonNum = singleSplitVal.common.trim() !== "" ? parseFloat(singleSplitVal.common) : null;
                    const splitPartNum = singleSplitVal.specPart.trim() !== "" ? parseFloat(singleSplitVal.specPart) : null;
                    const splitCommonOut = splitCommonNum !== null && (isNaN(splitCommonNum) || splitCommonNum < 0 || splitCommonNum > 25);
                    const splitPartOut = splitPartNum !== null && (isNaN(splitPartNum) || splitPartNum < 0 || splitPartNum > 15);

                    return (
                      <tr
                        key={c.id}
                        className={`transition-colors hover:bg-slate-50/80 ${
                          isDirty ? "bg-amber-50/30" : wasJustSaved ? "bg-emerald-50/30" : ""
                        }`}
                      >
                        {/* Index */}
                        <td className="py-3 px-4 text-center text-slate-400 font-mono text-[11px]">
                          {idx + 1}
                        </td>

                        {/* Roll Number */}
                        <td className="py-3 px-4 font-mono font-black text-slate-800">
                          <span className="bg-slate-100 border border-slate-200 px-2 py-0.5 rounded text-[11px] text-[#000080]">
                            {c.candidateCode || "—"}
                          </span>
                        </td>

                        {/* Candidate Name & Contact */}
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-2 flex-wrap">
                            <p className={`font-bold text-sm ${c.isAbsent ? "text-slate-400 line-through" : "text-slate-900"}`}>{c.fullName}</p>
                            {c.isAbsent && (
                              <Badge className="bg-rose-100 text-rose-800 border border-rose-300 text-[9px] font-black uppercase px-1.5 py-0">
                                ABSENT
                              </Badge>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-400 truncate max-w-[200px]">
                            {c.email || c.phone || "No contact info"}
                          </p>
                        </td>

                        {/* Applied Specialities */}
                        <td className="py-3 px-4">
                          <div className="flex flex-wrap gap-1 max-w-[280px]">
                            {specs.length === 0 ? (
                              <span className="text-slate-400 text-[11px]">General</span>
                            ) : (
                              specs.map((sp, sIdx) => (
                                <Badge
                                  key={sIdx}
                                  variant="outline"
                                  className="text-[10px] font-bold bg-indigo-50/70 border-indigo-200 text-indigo-700 px-2 py-0.5 rounded"
                                >
                                  {sp}
                                </Badge>
                              ))
                            )}
                          </div>
                        </td>

                        {/* Editable Per-Speciality MCQ Score Input(s) */}
                        {activeRubric?.hasSplitMcq && singleSplitEnt ? (
                          c.isAbsent ? (
                            <td colSpan={3} className="py-2.5 px-4">
                              <div className="text-center text-[11px] font-black uppercase tracking-wider text-rose-600 bg-rose-50 border border-rose-200 rounded-xl py-2.5 px-3">
                                Marked Absent
                              </div>
                            </td>
                          ) : (
                            <>
                              <td className="py-2.5 px-3">
                                <div className="relative w-28 mx-auto">
                                  <Input
                                    ref={(el) => { inputRefs.current[singleSplitKey] = el; }}
                                    type="number"
                                    inputMode="decimal"
                                    min={0}
                                    max={25}
                                    step={0.5}
                                    placeholder="0 - 25"
                                    value={singleSplitVal.common}
                                    onChange={(e) => handleSplitMarkChange(singleSplitKey, "common", e.target.value)}
                                    onKeyDown={(e) => handleKeyDown(e, idx, singleSplitKey)}
                                    onBlur={() => { if (dirty.has(singleSplitKey)) handleSaveSingle(singleSplitKey); }}
                                    className={`h-10 pr-9 text-center font-mono font-black text-sm rounded-xl shadow-inner ${
                                      splitCommonOut ? "border-red-400 bg-red-50 text-red-700" : dirty.has(singleSplitKey) ? "border-amber-400 bg-amber-50/80 text-amber-900" : "border-slate-200 bg-white text-slate-800"
                                    }`}
                                  />
                                  <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-400 pointer-events-none">/25</span>
                                </div>
                              </td>
                              <td className="py-2.5 px-3">
                                <div className="relative w-28 mx-auto">
                                  <Input
                                    type="number"
                                    inputMode="decimal"
                                    min={0}
                                    max={15}
                                    step={0.5}
                                    placeholder="0 - 15"
                                    value={singleSplitVal.specPart}
                                    onChange={(e) => handleSplitMarkChange(singleSplitKey, "specPart", e.target.value)}
                                    onKeyDown={(e) => handleKeyDown(e, idx, singleSplitKey)}
                                    onBlur={() => { if (dirty.has(singleSplitKey)) handleSaveSingle(singleSplitKey); }}
                                    className={`h-10 pr-9 text-center font-mono font-black text-sm rounded-xl shadow-inner ${
                                      splitPartOut ? "border-red-400 bg-red-50 text-red-700" : dirty.has(singleSplitKey) ? "border-amber-400 bg-amber-50/80 text-amber-900" : "border-slate-200 bg-white text-slate-800"
                                    }`}
                                  />
                                  <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-400 pointer-events-none">/15</span>
                                </div>
                              </td>
                              <td className="py-2.5 px-3 text-center">
                                <Badge className="bg-slate-900 text-white font-mono font-black text-xs px-2.5 py-1">
                                  {marks[singleSplitKey] ? `${marks[singleSplitKey]} / 40` : "— / 40"}
                                </Badge>
                              </td>
                            </>
                          )
                        ) : (
                        <td className="py-2.5 px-4">
                          {c.isAbsent ? (
                            <div className="text-center text-[11px] font-black uppercase tracking-wider text-rose-600 bg-rose-50 border border-rose-200 rounded-xl py-2.5 px-3">
                              Marked Absent
                            </div>
                          ) : (
                          <div className="flex flex-col items-center gap-1.5">
                            {specEntries.map((ent, eIdx) => {
                              const cellKey = makeKey(c.id, ent.specId);
                              if (ent.hasSplitMcq) {
                                const sp = splitMarks[cellKey] || { common: "", specPart: "" };
                                const cOut = sp.common.trim() !== "" && (isNaN(parseFloat(sp.common)) || parseFloat(sp.common) < 0 || parseFloat(sp.common) > 25);
                                const pOut = sp.specPart.trim() !== "" && (isNaN(parseFloat(sp.specPart)) || parseFloat(sp.specPart) < 0 || parseFloat(sp.specPart) > 15);
                                return (
                                  <div key={cellKey} className="flex items-center justify-center gap-1.5 flex-wrap">
                                    {specEntries.length > 1 && !activeSpecObj && (
                                      <span className="text-[10px] font-black text-slate-600 w-24 truncate text-right" title={ent.specName}>
                                        {ent.specName}:
                                      </span>
                                    )}
                                    <div className="relative w-20">
                                      <Input
                                        ref={(el) => { if (eIdx === 0) inputRefs.current[cellKey] = el; }}
                                        type="number"
                                        inputMode="decimal"
                                        min={0}
                                        max={25}
                                        step={0.5}
                                        placeholder="0-25"
                                        value={sp.common}
                                        onChange={(e) => handleSplitMarkChange(cellKey, "common", e.target.value)}
                                        onKeyDown={(e) => handleKeyDown(e, idx, cellKey)}
                                        onBlur={() => { if (dirty.has(cellKey)) handleSaveSingle(cellKey); }}
                                        className={`h-9 pr-7 text-center font-mono font-black text-xs rounded-lg ${cOut ? "border-red-400 bg-red-50 text-red-700" : "border-slate-200 bg-white"}`}
                                      />
                                      <span className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[9px] font-bold text-slate-400 pointer-events-none">/25</span>
                                    </div>
                                    <span className="text-slate-400 font-bold text-xs">+</span>
                                    <div className="relative w-20">
                                      <Input
                                        type="number"
                                        inputMode="decimal"
                                        min={0}
                                        max={15}
                                        step={0.5}
                                        placeholder="0-15"
                                        value={sp.specPart}
                                        onChange={(e) => handleSplitMarkChange(cellKey, "specPart", e.target.value)}
                                        onKeyDown={(e) => handleKeyDown(e, idx, cellKey)}
                                        onBlur={() => { if (dirty.has(cellKey)) handleSaveSingle(cellKey); }}
                                        className={`h-9 pr-7 text-center font-mono font-black text-xs rounded-lg ${pOut ? "border-red-400 bg-red-50 text-red-700" : "border-slate-200 bg-white"}`}
                                      />
                                      <span className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[9px] font-bold text-slate-400 pointer-events-none">/15</span>
                                    </div>
                                    <span className="text-[10px] font-mono font-bold text-slate-600">
                                      ={marks[cellKey] || "0"}
                                    </span>
                                  </div>
                                );
                              }
                              const cellVal = marks[cellKey] ?? "";
                              const cellDirty = dirty.has(cellKey);
                              const cellValid = cellVal !== "" && !isNaN(parseFloat(cellVal));
                              const cellNum = cellValid ? parseFloat(cellVal) : null;
                              const cellOut = cellNum !== null && (cellNum < 0 || cellNum > ent.mcqMax);
                              return (
                                <div key={cellKey} className="flex flex-col items-center">
                                  <div className="flex items-center justify-center gap-2">
                                    {specEntries.length > 1 && !activeSpecObj && (
                                      <span className="text-[10px] font-black text-slate-600 w-24 truncate text-right" title={ent.specName}>
                                        {ent.specName}:
                                      </span>
                                    )}
                                    <div className="relative w-28">
                                      <Input
                                        ref={(el) => {
                                          if (eIdx === 0 || activeSpecObj) inputRefs.current[cellKey] = el;
                                        }}
                                        type="number"
                                        inputMode="decimal"
                                        min={0}
                                        max={ent.mcqMax}
                                        step={0.5}
                                        placeholder={`0 - ${ent.mcqMax}`}
                                        value={cellVal}
                                        onChange={(e) => handleMarkChange(cellKey, e.target.value)}
                                        onKeyDown={(e) => handleKeyDown(e, idx, cellKey)}
                                        onBlur={() => {
                                          if (cellDirty) {
                                            handleSaveSingle(cellKey);
                                          }
                                        }}
                                        className={`h-10 pr-9 text-center font-mono font-black text-sm rounded-xl transition-all shadow-inner ${
                                          cellOut
                                            ? "border-red-400 bg-red-50 text-red-700 focus:ring-red-500"
                                            : cellDirty
                                            ? "border-amber-400 bg-amber-50/80 text-amber-900 focus:ring-amber-500 font-extrabold"
                                            : cellValid
                                            ? "border-emerald-300 bg-emerald-50/30 text-emerald-900 font-black"
                                            : "border-slate-200 bg-white text-slate-800"
                                        }`}
                                      />
                                      <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-400 pointer-events-none">
                                        /{ent.mcqMax}
                                      </span>
                                    </div>
                                  </div>
                                  {cellOut && (
                                    <p className="text-[10px] font-bold text-red-600 text-center mt-0.5">Must be 0 – {ent.mcqMax}</p>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                          )}
                        </td>
                        )}

                        {/* Status Indicator */}
                        <td className="py-3 px-4 text-center">
                          {c.isAbsent ? (
                            <Badge className="bg-rose-100 text-rose-800 border border-rose-300 text-[10px] font-black uppercase px-2 py-0.5">
                              Absent
                            </Badge>
                          ) : isDirty ? (
                            <Badge className="bg-amber-100 text-amber-800 border-amber-300 text-[10px] font-bold px-2 py-0.5">
                              Unsaved
                            </Badge>
                          ) : wasJustSaved ? (
                            <Badge className="bg-emerald-100 text-emerald-800 border-emerald-300 text-[10px] font-bold px-2 py-0.5 flex items-center gap-1 justify-center w-fit mx-auto">
                              <Check className="h-3 w-3 text-emerald-600" /> Saved
                            </Badge>
                          ) : allEntered ? (
                            <Badge className="bg-slate-100 text-slate-700 border-slate-200 text-[10px] font-bold px-2 py-0.5">
                              Recorded
                            </Badge>
                          ) : anyEntered ? (
                            <Badge className="bg-sky-100 text-sky-800 border-sky-200 text-[10px] font-bold px-2 py-0.5">
                              Partial
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-slate-400 border-dashed text-[10px] font-normal px-2 py-0.5">
                              Pending
                            </Badge>
                          )}
                        </td>

                        {/* Row Action */}
                        <td className="py-3 px-4 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            {!c.isAbsent && (
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={!isDirty || batchSaveMutation.isPending}
                                onClick={saveCandidateDirtyKeys}
                                className={`h-8 px-2.5 rounded-lg text-xs font-bold gap-1 transition-all ${
                                  isDirty
                                    ? "text-orange-600 hover:text-orange-700 hover:bg-orange-50 bg-orange-50/50"
                                    : "text-slate-300 hover:bg-transparent cursor-not-allowed"
                                }`}
                              >
                                <Save className="h-3.5 w-3.5" /> Save
                              </Button>
                            )}
                            {isSuperAdmin && (
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={toggleAbsentMutation.isPending}
                                onClick={() => toggleAbsentMutation.mutate({ candidateId: c.id, isAbsent: !c.isAbsent })}
                                className={`h-8 px-2.5 rounded-lg text-[11px] font-bold gap-1 cursor-pointer ${
                                  c.isAbsent
                                    ? "border-emerald-300 text-emerald-800 bg-emerald-50 hover:bg-emerald-100"
                                    : "border-rose-200 text-rose-700 bg-rose-50/60 hover:bg-rose-100"
                                }`}
                                title={c.isAbsent ? "Restore Candidate to Present (Super Admin)" : "Mark Candidate Absent (Super Admin Only)"}
                              >
                                {c.isAbsent ? <UserCheck className="h-3.5 w-3.5" /> : <UserX className="h-3.5 w-3.5" />}
                                {c.isAbsent ? "Present" : "Absent"}
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {canMergeDuplicates && (
        <DuplicateMergeDialog
          open={mergeOpen}
          onOpenChange={setMergeOpen}
          candidates={candidates.map((c) => ({
            id: c.id,
            candidateCode: c.candidateCode,
            fullName: c.fullName,
            email: c.email || "",
            specializations: c.specializations || [],
            mcqScore: c.mcqScore != null ? Number(c.mcqScore) : null,
            psychometricScore: c.psychometricScore != null ? Number(c.psychometricScore) : null,
            isAbsent: c.isAbsent,
          }))}
        />
      )}
    </div>
  );
}
