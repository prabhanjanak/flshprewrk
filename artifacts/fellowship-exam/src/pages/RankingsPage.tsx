import { useState, useEffect, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { useAuth } from "../contexts/AuthContext";
import { useProgram } from "../contexts/ProgramContext";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select";
import { Badge } from "../components/ui/badge";
import { Label } from "../components/ui/label";
import { Input } from "../components/ui/input";
import { useToast } from "../hooks/use-toast";
import { 
  Trophy, Medal, Award, Download, RefreshCw, 
  Sparkles, Loader2, Stethoscope, Search, FileText,
  User, CheckCircle2, ChevronRight, Filter
} from "lucide-react";
import { CandidateExamDialog } from "../components/CandidateExamDialog";
import { getSpecialityRubric, FELLOWSHIP_TOTAL_MAX } from "../lib/rubrics";

interface Program { id: number; name: string; code: string; academicYear: string; }
interface Speciality { id: number; programId: number; name: string; code: string; seats: number; }
interface CandidateRank {
  candidateId: number;
  candidateCode: string;
  fullName: string;
  mcqScore: number;
  mcqCommonScore?: number | null;
  mcqSpecPartScore?: number | null;
  hasSplitMcq?: boolean;
  mcqMax?: number;
  vivaMax?: number;
  psychometricScore: number;
  interviewScore: number;
  totalScore: number;
  rank: number | null;
  specialityRank: number | null;
  segmentRank: number | null;
  topPreference: string | null;
  appliedSpecialityNames?: string[];
  specialityBreakdown?: Array<{
    specialityId: number;
    specialityName: string;
    specialityCode: string;
    vivaScore: number;
    totalScore: number;
    rank: number | null;
    vivaStatus: "complete" | "pending" | "override";
  }>;
  unitName: string | null;
  status: string | null;
  preferredLocations: string[];
  phone: string;
  email: string;
  photoUrl?: string | null;
  vivaStatus?: "complete" | "pending" | "override";
  isPendingViva?: boolean;
}

const statusColors: Record<string, string> = {
  allocated: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/20 dark:text-emerald-300",
  Accepted: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/20 dark:text-emerald-300",
  Upgraded: "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/20 dark:text-blue-300",
  Withdrawn: "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/20 dark:text-rose-300",
  WAITLISTED: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/20 dark:text-amber-300",
  waitlisted: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/20 dark:text-amber-300",
  rejected: "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/20 dark:text-rose-300",
  pending: "bg-slate-50 text-slate-700 border-slate-200 dark:bg-slate-900 dark:text-slate-400",
};

function fmt(v: number | null) {
  return v != null ? Number(v).toFixed(1) : "—";
}

export default function RankingsPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const { activeProgramId, setActiveProgramId } = useProgram();
  const qc = useQueryClient();

  const [selectedProgram, setSelectedProgram] = useState<string>(activeProgramId ? String(activeProgramId) : "");
  const [selectedSpeciality, setSelectedSpeciality] = useState<string>("all");
  const [selectedSegment, setSelectedSegment] = useState<string>("all");
  const [selectedExam, setSelectedExam] = useState<string>("all");
  const [selectedVivaStatus, setSelectedVivaStatus] = useState<string>("all");
  const [selectedStatus, setSelectedStatus] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [selectedCandidateId, setSelectedCandidateId] = useState<number | null>(null);
  const [exportingType, setExportingType] = useState<"excel" | "pdf" | "attendance" | null>(null);

  const token = typeof window !== "undefined" ? localStorage.getItem("fellowship_token") : "";

  // Synchronize with activeProgramId
  useEffect(() => {
    if (activeProgramId) {
      setSelectedProgram(String(activeProgramId));
    }
  }, [activeProgramId]);

  // Fetch Programs
  const { data: programs = [] } = useQuery<Program[]>({
    queryKey: ["programs"],
    queryFn: () => api.get<Program[]>("/programs"),
  });

  // Auto select active program
  useEffect(() => {
    if (programs.length > 0 && !selectedProgram) {
      const initial = activeProgramId ? String(activeProgramId) : String(programs[0]!.id);
      setSelectedProgram(initial);
    }
  }, [programs, selectedProgram, activeProgramId]);

  // Fetch Specialities of selected program
  const { data: specialities = [] } = useQuery<Speciality[]>({
    queryKey: ["specialities", selectedProgram],
    queryFn: () => api.get<Speciality[]>(`/specialities?programId=${selectedProgram}`),
    enabled: !!selectedProgram,
  });

  // Fetch Exams under selected program
  const { data: exams = [] } = useQuery<{ id: number; title: string; kind: string }[]>({
    queryKey: ["exams", selectedProgram],
    queryFn: () => api.get<{ id: number; title: string; kind: string }[]>(`/exams?programId=${selectedProgram}`),
    enabled: !!selectedProgram,
  });

  const buildFilterQueryString = (includeAllExportFilters: boolean = true) => {
    const params = new URLSearchParams();
    params.set("programId", selectedProgram);
    if (selectedSpeciality && selectedSpeciality !== "all") params.set("specialityId", selectedSpeciality);
    if (includeAllExportFilters) {
      if (selectedSegment && selectedSegment !== "all") params.set("segment", selectedSegment);
      if (selectedExam && selectedExam !== "all") params.set("examId", selectedExam);
      if (selectedVivaStatus && selectedVivaStatus !== "all") params.set("vivaStatus", selectedVivaStatus);
      if (selectedStatus && selectedStatus !== "all") params.set("status", selectedStatus);
      if (searchQuery.trim()) params.set("q", searchQuery.trim());
    }
    return params.toString();
  };

  // Fetch Rankings based on all active filters
  const { data: rankings = [], isLoading, refetch: refetchRankings, isFetching } = useQuery<CandidateRank[]>({
    queryKey: ["rankings", selectedProgram, selectedSpeciality, selectedSegment, selectedExam, selectedVivaStatus, selectedStatus],
    queryFn: () => {
      const params = new URLSearchParams();
      params.set("programId", selectedProgram);
      if (selectedSpeciality && selectedSpeciality !== "all") params.set("specialityId", selectedSpeciality);
      if (selectedSegment && selectedSegment !== "all") params.set("segment", selectedSegment);
      if (selectedExam && selectedExam !== "all") params.set("examId", selectedExam);
      if (selectedVivaStatus && selectedVivaStatus !== "all") params.set("vivaStatus", selectedVivaStatus);
      if (selectedStatus && selectedStatus !== "all") params.set("status", selectedStatus);
      return api.get<CandidateRank[]>(`/rankings?${params.toString()}`);
    },
    enabled: !!selectedProgram,
  });

  // Filter locally for instant search + Sort Candidates by Total Score and Tie-Breakers
  const sortedRankings = useMemo(() => {
    let list = [...rankings];
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter(r =>
        r.fullName?.toLowerCase().includes(q) ||
        r.candidateCode?.toLowerCase().includes(q) ||
        r.email?.toLowerCase().includes(q) ||
        r.phone?.includes(q)
      );
    }
    return list.sort((a, b) => {
      if (b.totalScore !== a.totalScore) {
        return b.totalScore - a.totalScore;
      }
      const rankA = a.specialityRank ?? a.rank ?? 99999;
      const rankB = b.specialityRank ?? b.rank ?? 99999;
      return rankA - rankB;
    });
  }, [rankings, searchQuery]);

  const downloadExportFile = async (
    kind: "excel" | "pdf" | "attendance",
    endpoint: string,
    fallbackFilename: string,
    successTitle: string
  ) => {
    if (!selectedProgram) return;
    setExportingType(kind);
    try {
      const res = await fetch(endpoint, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        credentials: "include",
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        throw new Error(errText || `Download failed (${res.status})`);
      }
      const blob = await res.blob();
      const cd = res.headers.get("content-disposition") || "";
      const match = cd.match(/filename="?([^"]+)"?/i);
      const filename = match?.[1] || fallbackFilename;
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast({ title: successTitle, description: `Downloaded ${filename}` });
    } catch (err: any) {
      toast({ title: "Download failed", description: err?.message || "Could not export file", variant: "destructive" });
    } finally {
      setExportingType(null);
    }
  };

  const handleExportExcel = () => {
    void downloadExportFile(
      "excel",
      `/api/rankings/export?${buildFilterQueryString(true)}`,
      `Rankings_${selectedSpeciality !== "all" ? "Filtered" : "All"}.xlsx`,
      "Rank Sheet Excel Downloaded"
    );
  };

  const handleExportPdf = () => {
    void downloadExportFile(
      "pdf",
      `/api/rankings/export-pdf?${buildFilterQueryString(true)}`,
      `Merit_Rank_Sheet.pdf`,
      "Rank Sheet PDF Downloaded"
    );
  };

  const handleExportAttendancePdf = () => {
    void downloadExportFile(
      "attendance",
      `/api/candidates/attendance-sheet-pdf?${buildFilterQueryString(false)}`,
      `Attendance_Sheet.pdf`,
      "Attendance Sheet PDF Downloaded"
    );
  };

  const currentSpecName = selectedSpeciality === "all" 
    ? "All Specializations" 
    : specialities.find(s => String(s.id) === selectedSpeciality)?.name || "Specialization";

  const topScore = sortedRankings.length > 0 ? sortedRankings[0].totalScore : 0;
  const avgViva = sortedRankings.length > 0 
    ? (sortedRankings.reduce((acc, r) => acc + (r.interviewScore || 0), 0) / sortedRankings.length) 
    : 0;
  const avgMcq = sortedRankings.length > 0 
    ? (sortedRankings.reduce((acc, r) => acc + (r.mcqScore || 0), 0) / sortedRankings.length) 
    : 0;

  return (
    <div className="min-h-screen bg-slate-50/60 p-4 md:p-8 space-y-6 animate-in fade-in duration-500">
      
      {/* ── HEADER ─────────────────────────────────────────────────── */}
      <div className="relative overflow-hidden rounded-[28px] bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 p-8 text-white shadow-xl">
        <div className="absolute right-0 top-0 h-full w-1/3 bg-[radial-gradient(circle_at_center,_var(--tw-gradient-stops))] from-indigo-500/20 to-transparent blur-3xl" />
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-orange-400 text-xs font-black uppercase tracking-widest">
              <Trophy className="h-4 w-4" />
              <span>Counseling Merit Register & Score Ledger</span>
            </div>
            <h1 className="text-3xl md:text-4xl font-black tracking-tight">Merit Rankings</h1>
            <p className="text-slate-300 text-sm max-w-xl font-medium leading-relaxed">
              Consolidated rank standings according to MCQ exam scores, Mind Matters psychometry marks, and Doctor Viva interview evaluations.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            {selectedProgram && (
              <>
                <Button 
                  onClick={handleExportExcel}
                  disabled={exportingType !== null}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs uppercase tracking-wider rounded-xl h-11 px-4 shadow-lg gap-2"
                >
                  {exportingType === "excel" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} Rank Sheet (Excel)
                </Button>
                <Button
                  onClick={handleExportPdf}
                  disabled={exportingType !== null}
                  className="bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs uppercase tracking-wider rounded-xl h-11 px-4 shadow-lg gap-2"
                >
                  {exportingType === "pdf" ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />} Rank Sheet (PDF)
                </Button>
                <Button
                  onClick={handleExportAttendancePdf}
                  disabled={exportingType !== null}
                  variant="outline"
                  className="bg-white/10 hover:bg-white/20 text-white border-white/25 font-bold text-xs uppercase tracking-wider rounded-xl h-11 px-4 shadow-sm gap-2"
                >
                  {exportingType === "attendance" ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4 text-orange-300" />} Attendance Sheet (PDF)
                </Button>
              </>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => refetchRankings()}
              disabled={isFetching}
              className="h-11 px-4 rounded-xl bg-white/10 hover:bg-white/20 text-white border-white/20 font-bold text-xs uppercase tracking-wider gap-2 shrink-0"
            >
              <RefreshCw className={`h-4 w-4 ${isFetching ? "animate-spin" : ""}`} />
            </Button>
          </div>
        </div>
      </div>

      {/* ── FILTER BAR ──────────────────────────────────────── */}
      <Card className="border border-slate-200 shadow-sm bg-white p-6 rounded-[24px]">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2">
              <Filter className="h-4 w-4 text-orange-500" />
              <h3 className="text-xs font-black uppercase tracking-wider text-slate-800">
                Filter Rank List &amp; Exports (Program, Specialization, Segment, Status &amp; Search)
              </h3>
            </div>
            {(selectedSpeciality !== "all" || selectedSegment !== "all" || selectedExam !== "all" || selectedVivaStatus !== "all" || selectedStatus !== "all" || searchQuery.trim() !== "") && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSelectedSpeciality("all");
                  setSelectedSegment("all");
                  setSelectedExam("all");
                  setSelectedVivaStatus("all");
                  setSelectedStatus("all");
                  setSearchQuery("");
                }}
                className="h-8 px-3 rounded-lg text-[11px] font-bold text-orange-700 hover:bg-orange-50"
              >
                Reset Filters
              </Button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3.5">
            
            {/* Step 1: Program */}
            <div className="space-y-1.5">
              <Label className="text-[10px] font-black uppercase text-slate-500 tracking-wider">
                1. Program
              </Label>
              <Select 
                value={selectedProgram} 
                onValueChange={(val) => { 
                  setSelectedProgram(val); 
                  setSelectedSpeciality("all"); 
                  setSelectedSegment("all");
                  setSelectedExam("all"); 
                }}
              >
                <SelectTrigger className="h-11 rounded-xl border-slate-200 bg-slate-50/50 font-bold text-xs focus:ring-orange-500">
                  <SelectValue placeholder="Select Program…" />
                </SelectTrigger>
                <SelectContent className="rounded-xl">
                  {programs.map((p) => (
                    <SelectItem key={p.id} value={String(p.id)} className="text-xs font-semibold">
                      {p.name} ({p.academicYear})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Step 2: Specialization */}
            <div className="space-y-1.5">
              <Label className="text-[10px] font-black uppercase text-slate-500 tracking-wider">
                2. Specialization
              </Label>
              <Select 
                value={selectedSpeciality} 
                onValueChange={setSelectedSpeciality}
              >
                <SelectTrigger className="h-11 rounded-xl border-slate-200 bg-slate-50/50 font-bold text-xs focus:ring-orange-500">
                  <SelectValue placeholder="All Specializations" />
                </SelectTrigger>
                <SelectContent className="rounded-xl">
                  <SelectItem value="all" className="text-xs font-bold text-orange-600">
                    ★ All Specializations
                  </SelectItem>
                  {specialities.map((s) => (
                    <SelectItem key={s.id} value={String(s.id)} className="text-xs font-semibold">
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Step 3: Segment */}
            <div className="space-y-1.5">
              <Label className="text-[10px] font-black uppercase text-slate-500 tracking-wider">
                3. Track / Segment
              </Label>
              <Select value={selectedSegment} onValueChange={setSelectedSegment}>
                <SelectTrigger className="h-11 rounded-xl border-slate-200 bg-slate-50/50 font-bold text-xs focus:ring-orange-500">
                  <SelectValue placeholder="All Tracks" />
                </SelectTrigger>
                <SelectContent className="rounded-xl">
                  <SelectItem value="all" className="text-xs font-semibold">All Tracks</SelectItem>
                  <SelectItem value="Anterior" className="text-xs font-semibold">Anterior Segment</SelectItem>
                  <SelectItem value="Retina" className="text-xs font-semibold">Retina &amp; Vitreous</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {/* Step 4: Exam Cycle */}
            <div className="space-y-1.5">
              <Label className="text-[10px] font-black uppercase text-slate-500 tracking-wider">
                4. Exam / Stage
              </Label>
              <Select value={selectedExam} onValueChange={setSelectedExam}>
                <SelectTrigger className="h-11 rounded-xl border-slate-200 bg-slate-50/50 font-bold text-xs focus:ring-orange-500">
                  <SelectValue placeholder="All Cycles" />
                </SelectTrigger>
                <SelectContent className="rounded-xl">
                  <SelectItem value="all" className="text-xs font-semibold">
                    All Examination Cycles
                  </SelectItem>
                  {exams.map((e) => (
                    <SelectItem key={e.id} value={String(e.id)} className="text-xs font-semibold">
                      {e.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Step 5: Viva & Admission Status */}
            <div className="space-y-1.5">
              <Label className="text-[10px] font-black uppercase text-slate-500 tracking-wider">
                5. Viva &amp; Selection
              </Label>
              <div className="grid grid-cols-2 gap-1.5">
                <Select value={selectedVivaStatus} onValueChange={setSelectedVivaStatus}>
                  <SelectTrigger className="h-11 rounded-xl border-slate-200 bg-slate-50/50 font-bold text-xs focus:ring-orange-500">
                    <SelectValue placeholder="Viva" />
                  </SelectTrigger>
                  <SelectContent className="rounded-xl">
                    <SelectItem value="all" className="text-xs font-semibold">All Viva</SelectItem>
                    <SelectItem value="evaluated" className="text-xs font-semibold">Evaluated</SelectItem>
                    <SelectItem value="pending" className="text-xs font-semibold">Pending</SelectItem>
                  </SelectContent>
                </Select>
                <Select value={selectedStatus} onValueChange={setSelectedStatus}>
                  <SelectTrigger className="h-11 rounded-xl border-slate-200 bg-slate-50/50 font-bold text-xs focus:ring-orange-500">
                    <SelectValue placeholder="Status" />
                  </SelectTrigger>
                  <SelectContent className="rounded-xl">
                    <SelectItem value="all" className="text-xs font-semibold">All Status</SelectItem>
                    <SelectItem value="allocated" className="text-xs font-semibold">Selected</SelectItem>
                    <SelectItem value="interview_completed" className="text-xs font-semibold">Interview Done</SelectItem>
                    <SelectItem value="waitlisted" className="text-xs font-semibold">Waitlisted</SelectItem>
                    <SelectItem value="rejected" className="text-xs font-semibold">Not Selected</SelectItem>
                    <SelectItem value="pending" className="text-xs font-semibold">Under Review</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Step 6: Candidate Search */}
            <div className="space-y-1.5">
              <Label className="text-[10px] font-black uppercase text-slate-500 tracking-wider">
                6. Search Candidate
              </Label>
              <div className="relative">
                <Search className="absolute left-3.5 top-3.5 h-4 w-4 text-slate-400" />
                <Input
                  placeholder="Name, Code, Email..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="h-11 pl-10 rounded-xl border-slate-200 bg-slate-50/50 font-semibold text-xs"
                />
              </div>
            </div>

          </div>

          {/* Quick Speciality Pill Badges */}
          {specialities.length > 0 && (
            <div className="pt-2 flex items-center gap-1.5 flex-wrap">
              <span className="text-[10px] font-black uppercase text-slate-400 mr-1">Quick Select:</span>
              <button
                type="button"
                onClick={() => setSelectedSpeciality("all")}
                className={`px-3 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all ${
                  selectedSpeciality === "all"
                    ? "bg-slate-900 text-white shadow-xs"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                All Specializations
              </button>
              {specialities.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSelectedSpeciality(String(s.id))}
                  className={`px-3 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all ${
                    selectedSpeciality === String(s.id)
                      ? "bg-orange-600 text-white shadow-xs"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                  }`}
                >
                  {s.name}
                </button>
              ))}
            </div>
          )}
        </div>
      </Card>

      {/* ── METRICS STRIP ──────────────────────────────────────────── */}
      {selectedProgram && rankings.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <Card className="border border-slate-200 shadow-xs p-4 rounded-2xl bg-white">
            <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest leading-none mb-1.5">Ranked Candidates</p>
            <p className="text-2xl font-black text-slate-900 font-mono">{sortedRankings.length}</p>
          </Card>
          <Card className="border border-slate-200 shadow-xs p-4 rounded-2xl bg-white">
            <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest leading-none mb-1.5">Top Merit Score</p>
            <p className="text-2xl font-black text-emerald-600 font-mono">{topScore.toFixed(1)}</p>
          </Card>
          <Card className="border border-slate-200 shadow-xs p-4 rounded-2xl bg-white">
            <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest leading-none mb-1.5">Average MCQ</p>
            <p className="text-2xl font-black text-indigo-600 font-mono">{avgMcq.toFixed(1)}</p>
          </Card>
          <Card className="border border-slate-200 shadow-xs p-4 rounded-2xl bg-white">
            <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest leading-none mb-1.5">Average Viva</p>
            <p className="text-2xl font-black text-orange-600 font-mono">{avgViva.toFixed(1)}</p>
          </Card>
        </div>
      )}

      {/* ── RANK LIST TABLE ────────────────────────────────────────── */}
      {!selectedProgram ? (
        <Card className="border-dashed py-16 text-center bg-white rounded-2xl">
          <CardContent className="space-y-3">
            <Trophy className="h-12 w-12 mx-auto text-slate-300" />
            <p className="text-slate-500 font-medium">Please select an academic program to view rankings.</p>
          </CardContent>
        </Card>
      ) : isLoading ? (
        <div className="py-20 flex flex-col items-center justify-center gap-3 text-slate-400">
          <Loader2 className="h-8 w-8 animate-spin text-orange-500" />
          <span className="text-xs uppercase font-black tracking-widest animate-pulse">Calculating Ranks and Computing Merit Matrix...</span>
        </div>
      ) : sortedRankings.length === 0 ? (
        <Card className="border-dashed py-16 text-center bg-white rounded-2xl">
          <CardContent className="space-y-3">
            <Trophy className="h-12 w-12 mx-auto text-slate-300" />
            <p className="text-slate-500 font-bold text-sm">No candidates found for the selected filters.</p>
            <p className="text-xs text-slate-400">Try selecting "All Specializations" or changing the exam cycle filter.</p>
          </CardContent>
        </Card>
      ) : (
        <Card className="border border-slate-200 shadow-sm bg-white rounded-[24px] overflow-hidden">
          <CardHeader className="p-5 border-b border-slate-100 bg-slate-50/50 flex flex-row items-center justify-between">
            <div className="flex items-center gap-2">
              <Trophy className="h-4 w-4 text-amber-500" />
              <CardTitle className="text-base font-black text-slate-900 tracking-tight">
                {currentSpecName} — Candidate Admissions Directory ({sortedRankings.length} Candidates)
              </CardTitle>
            </div>
            <span className="text-xs font-bold text-slate-500">
              Interview Evaluation & Fellowship Allocation Status
            </span>
          </CardHeader>

          <div className="overflow-x-auto">
            {(() => {
              const activeSpecRubric = selectedSpeciality !== "all" ? getSpecialityRubric(currentSpecName) : null;
              const showSplitMcqCols = Boolean(activeSpecRubric?.hasSplitMcq);
              return (
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="bg-slate-50/80 border-b border-slate-200/80 text-xs uppercase font-extrabold text-slate-600 tracking-wider">
                  <th className="px-4 py-3.5 text-left w-20">Rank</th>
                  <th className="px-4 py-3.5 text-left">Candidate Dossier</th>
                  <th className="px-3 py-3.5 text-left">Specialization</th>
                  {showSplitMcqCols ? (
                    <>
                      <th className="px-3 py-3.5 text-center w-24">Common (/25)</th>
                      <th className="px-3 py-3.5 text-center w-24">Spec (/15)</th>
                    </>
                  ) : (
                    <th className="px-3 py-3.5 text-center w-24">
                      {activeSpecRubric ? `MCQ (/${activeSpecRubric.mcqMax})` : "MCQ"}
                    </th>
                  )}
                  <th className="px-3 py-3.5 text-center w-28">
                    {activeSpecRubric ? `Doctor Viva (/${activeSpecRubric.vivaMax})` : "Doctor Viva"}
                  </th>
                  <th className="px-3 py-3.5 text-center w-28">Mind Matter (/10)</th>
                  <th className="px-3 py-3.5 text-center w-28">Total (/{FELLOWSHIP_TOTAL_MAX})</th>
                  <th className="px-3 py-3.5 text-left">Status & Unit</th>
                  <th className="px-4 py-3.5 text-right w-48">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sortedRankings.map((r, idx) => {
                  const currentRank = idx + 1;
                  const isAllocated = r.status === "allocated" || r.status === "Accepted" || r.status === "Upgraded";

                  return (
                    <tr 
                      key={r.candidateId} 
                      className={`hover:bg-slate-50/60 transition-colors ${
                        isAllocated ? "bg-emerald-50/30" : ""
                      }`}
                    >
                      {/* Rank Position */}
                      <td className="px-4 py-4 text-left">
                        {r.isPendingViva || r.vivaStatus === "pending" ? (
                          <Badge variant="outline" className="text-[10px] font-bold text-amber-700 border-amber-300 bg-amber-50">
                            Pending
                          </Badge>
                        ) : (() => {
                          const displayRank = (selectedSpeciality !== "all" ? r.rank : r.specialityRank) ?? currentRank;
                          return displayRank <= 3 ? (
                            <div className="flex items-center gap-1.5">
                              <Medal className={`h-5 w-5 ${
                                displayRank === 1 ? "text-yellow-500 fill-yellow-500" : displayRank === 2 ? "text-slate-400 fill-slate-400" : "text-amber-600 fill-amber-600"
                              }`} />
                              <span className="font-black text-sm font-mono text-slate-900">#{displayRank}</span>
                            </div>
                          ) : (
                            <span className="font-bold text-slate-700 font-mono text-sm">#{displayRank}</span>
                          );
                        })()}
                      </td>

                      {/* Candidate Identity */}
                      <td className="px-4 py-4 text-left">
                        <div className="flex flex-col">
                          <button
                            type="button"
                            onClick={() => setSelectedCandidateId(r.candidateId)}
                            className="text-left font-black text-slate-900 hover:text-orange-600 hover:underline cursor-pointer transition-colors text-sm flex items-center gap-2 flex-wrap"
                            title="Click to open full Examination Dossier"
                          >
                            {r.fullName}
                            <span className="text-xs font-mono text-slate-600 bg-slate-100 px-2 py-0.5 rounded-full uppercase font-bold">
                              {r.candidateCode}
                            </span>
                          </button>
                          <div className="flex items-center gap-2 text-xs text-slate-500 font-medium mt-1">
                            <span>{r.email}</span>
                            {r.phone && <span>· {r.phone}</span>}
                          </div>
                        </div>
                      </td>

                      {/* Specialization (with multi-speciality breakdown when in All view) */}
                      <td className="px-3 py-4 text-left">
                        {selectedSpeciality === "all" && r.specialityBreakdown && r.specialityBreakdown.length > 1 ? (
                          <div className="flex flex-col gap-1">
                            {r.specialityBreakdown.map((sb) => (
                              <div key={sb.specialityId} className="flex items-center gap-1.5 flex-wrap">
                                <Badge variant="outline" className="text-[10px] font-bold text-slate-800 bg-slate-50 border-slate-200">
                                  {sb.specialityName}
                                </Badge>
                                <span className="text-[10px] font-mono text-indigo-700 font-bold">
                                  Viva: {sb.vivaStatus === "pending" ? "Pend" : sb.vivaScore.toFixed(1)} · Tot: {sb.totalScore.toFixed(1)}
                                  {sb.rank ? ` (#${sb.rank})` : ""}
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <Badge variant="outline" className="text-xs font-bold text-slate-800 bg-slate-50 border-slate-200">
                            {selectedSpeciality !== "all" ? currentSpecName : (r.topPreference || currentSpecName)}
                          </Badge>
                        )}
                      </td>

                      {/* MCQ Columns (Split 25 + 15 for Cornea/Glaucoma/Pediatric/Oculoplasty, or single column) */}
                      {showSplitMcqCols ? (
                        <>
                          <td className="px-3 py-4 text-center font-mono font-bold text-slate-800">
                            {r.mcqCommonScore != null ? (
                              <>{Number(r.mcqCommonScore).toFixed(1)}<span className="text-[10px] font-normal text-slate-400">/25</span></>
                            ) : "—"}
                          </td>
                          <td className="px-3 py-4 text-center font-mono font-bold text-slate-800">
                            {r.mcqSpecPartScore != null ? (
                              <>{Number(r.mcqSpecPartScore).toFixed(1)}<span className="text-[10px] font-normal text-slate-400">/15</span></>
                            ) : "—"}
                          </td>
                        </>
                      ) : (
                        <td className="px-3 py-4 text-center font-mono font-bold text-slate-800">
                          {(() => {
                            const rowRubric = getSpecialityRubric(
                              selectedSpeciality !== "all" ? currentSpecName : (r.topPreference || currentSpecName)
                            );
                            return (
                              <div className="flex flex-col items-center">
                                <span>
                                  {Number(r.mcqScore ?? 0).toFixed(1)}
                                  <span className="text-[10px] font-normal text-slate-400">/{rowRubric.mcqMax}</span>
                                </span>
                                {rowRubric.hasSplitMcq && (r.mcqCommonScore != null || r.mcqSpecPartScore != null) && (
                                  <span className="text-[9px] font-semibold text-slate-500">
                                    ({r.mcqCommonScore ?? 0}+{r.mcqSpecPartScore ?? 0})
                                  </span>
                                )}
                              </div>
                            );
                          })()}
                        </td>
                      )}

                      {/* Doctor Viva (/60 or /75) */}
                      <td className="px-3 py-4 text-center">
                        {r.isPendingViva || r.vivaStatus === "pending" ? (
                          <Badge variant="outline" className="text-[10px] font-bold text-slate-500 border-slate-300 bg-slate-50">
                            Pending
                          </Badge>
                        ) : (
                          (() => {
                            const rowRubric = getSpecialityRubric(
                              selectedSpeciality !== "all" ? currentSpecName : (r.topPreference || currentSpecName)
                            );
                            return (
                              <span className="font-mono font-bold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded-md border border-indigo-200">
                                {Number(r.interviewScore ?? 0).toFixed(1)}
                                <span className="text-[10px] font-normal text-indigo-400">/{rowRubric.vivaMax}</span>
                              </span>
                            );
                          })()
                        )}
                      </td>

                      {/* Mind Matters (/10) */}
                      <td className="px-3 py-4 text-center">
                        <span className="font-mono font-bold text-amber-700 bg-amber-50 px-2 py-0.5 rounded-md border border-amber-200">
                          {Number(r.psychometricScore ?? 0).toFixed(1)}
                        </span>
                      </td>

                      {/* Total Score (/110) */}
                      <td className="px-3 py-4 text-center">
                        <Badge className="bg-slate-900 text-white font-mono font-black text-xs px-2.5 py-1 rounded-lg">
                          {Number(r.totalScore ?? 0).toFixed(1)}
                        </Badge>
                      </td>

                      {/* Admission Status & Assigned Unit */}
                      <td className="px-3 py-4 text-left space-y-1">
                        <div>
                          {isAllocated ? (
                            <Badge className="bg-emerald-100 text-emerald-800 border-emerald-300 font-extrabold text-[10px] px-2 py-0.5">
                              <CheckCircle2 className="h-3 w-3 mr-1 inline text-emerald-600" />
                              Selected Fellow
                            </Badge>
                          ) : r.status === "interview_completed" ? (
                            <Badge className="bg-blue-100 text-blue-800 border-blue-300 font-extrabold text-[10px] px-2 py-0.5">
                              Interview Completed
                            </Badge>
                          ) : r.status === "waitlisted" ? (
                            <Badge className="bg-amber-100 text-amber-800 border-amber-300 font-extrabold text-[10px] px-2 py-0.5">
                              Waitlisted
                            </Badge>
                          ) : r.status === "rejected" ? (
                            <Badge className="bg-rose-100 text-rose-800 border-rose-300 font-extrabold text-[10px] px-2 py-0.5">
                              Not Selected
                            </Badge>
                          ) : (
                            <Badge className="bg-slate-100 text-slate-700 border-slate-200 font-bold text-[10px] px-2 py-0.5">
                              {r.status || "Under Review"}
                            </Badge>
                          )}
                        </div>
                        <div className="text-[11px] font-bold">
                          {r.unitName ? (
                            <span className="text-indigo-700">{r.unitName}</span>
                          ) : (
                            <span className="text-slate-400 italic font-normal">Unit: Not Assigned</span>
                          )}
                        </div>
                      </td>

                      {/* Action Buttons */}
                      <td className="px-5 py-4 text-right">
                        <div className="flex items-center justify-end gap-1.5 flex-wrap">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setSelectedCandidateId(r.candidateId)}
                            className="h-7 text-[10px] font-bold uppercase gap-1 text-orange-700 border-orange-200 bg-orange-50/50 hover:bg-orange-100 rounded-lg"
                            title="Review full dossier and record selection decision"
                          >
                            <Stethoscope className="h-3 w-3 text-orange-600" /> Review
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => downloadExportFile(
                              "pdf",
                              `/api/candidates/${r.candidateId}/call-letter-pdf?download=1`,
                              `Interview_Call_Letter_${r.candidateCode}.pdf`,
                              "Call Letter Downloaded"
                            )}
                            className="h-7 text-[10px] font-bold uppercase gap-1 text-blue-700 border-blue-200 bg-blue-50/50 hover:bg-blue-100 rounded-lg"
                            title="Download Interview Call Letter PDF"
                          >
                            <FileText className="h-3 w-3 text-blue-600" /> Call Letter
                          </Button>
                          {isAllocated && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => downloadExportFile(
                                "pdf",
                                `/api/candidates/${r.candidateId}/offer-letter-pdf?download=1`,
                                `Fellowship_Offer_Letter_${r.candidateCode}.pdf`,
                                "Offer Letter Downloaded"
                              )}
                              className="h-7 text-[10px] font-bold uppercase gap-1 text-purple-700 border-purple-200 bg-purple-50/50 hover:bg-purple-100 rounded-lg"
                              title="Download Fellowship Offer Letter PDF"
                            >
                              <Award className="h-3 w-3 text-purple-600" /> Offer Letter
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
              );
            })()}
          </div>
        </Card>
      )}

      {/* Candidate Examination Dialog Modal */}
      <CandidateExamDialog
        candidateId={selectedCandidateId}
        open={!!selectedCandidateId}
        onClose={() => setSelectedCandidateId(null)}
        onSaved={() => refetchRankings()}
      />
    </div>
  );
}

