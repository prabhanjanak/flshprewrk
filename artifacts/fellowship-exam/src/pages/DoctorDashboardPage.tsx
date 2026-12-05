import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { api } from "../lib/api";
import { useAuth } from "../contexts/AuthContext";
import { Badge } from "../components/ui/badge";
import {
  Users, CheckCircle2, Clock, Target, Stethoscope,
  TrendingUp, Award, Loader2, RefreshCw, Info,
  CalendarCheck, LayoutDashboard, AlertCircle, ArrowRight,
  Search,
} from "lucide-react";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { CandidateExamDialog } from "../components/CandidateExamDialog";
import { SeatMatrixModal } from "../components/SeatMatrixModal";
import { Grid3x3 } from "lucide-react";

interface DoctorStats {
  panelId?: number | null;
  panelName: string | null;
  roomNumber?: string | null;
  examDate?: string | null;
  specialityId?: number | null;
  specialityName: string | null;
  isMindMatterPanel?: boolean;
  marksEntryEnabled?: boolean;
  panels?: Array<{
    panelId: number;
    panelName: string;
    roomNumber?: string | null;
    examDate?: string | null;
    specialityId: number | null;
    specialityName: string | null;
    isMindMatter: boolean;
    marksEntryEnabled: boolean;
  }>;
  totalAssigned: number;
  totalCompleted: number;
  remaining: number;
  avgInterviewMinutes: number | null;
  recentlyScoredCandidates: Array<{
    id: number;
    candidateId: number;
    candidateName: string;
    candidateCode: string;
    score: number;
    scoredAt: string | null;
  }>;
}

export default function DoctorDashboardPage({ onOpenExamination }: { onOpenExamination?: () => void } = {}) {
  const { user } = useAuth();
  const [, setLocation] = useLocation();
  const [selectedCandidateId, setSelectedCandidateId] = useState<number | null>(null);
  const [selectedPanelId, setSelectedPanelId] = useState<number | null>(null);
  const [seatMatrixOpen, setSeatMatrixOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "pending" | "completed">("all");

  const { data: stats, isLoading, refetch, isFetching } = useQuery<DoctorStats>({
    queryKey: ["doctor-stats", selectedPanelId],
    queryFn: () =>
      api.get<DoctorStats>(
        selectedPanelId ? `/dashboard/doctor-stats?panelId=${selectedPanelId}` : "/dashboard/doctor-stats"
      ),
    refetchInterval: 30000,
    retry: false,
  });

  const effectivePanelId = selectedPanelId || stats?.panelId;

  const { data: assignments = [], isLoading: assignmentsLoading, refetch: refetchAssignments } = useQuery<any[]>({
    queryKey: ["doctor-assignments", effectivePanelId],
    queryFn: () =>
      api.get<any[]>(
        effectivePanelId ? `/interviews/assignments?panelId=${effectivePanelId}` : "/interviews/assignments"
      ),
    enabled: !!stats?.panelName,
    refetchInterval: 10000,
  });

  const pendingAssignmentsCount = assignments.filter((a) => !a.existingScore).length;
  const completedAssignmentsCount = assignments.filter((a) => !!a.existingScore).length;

  const filteredAssignments = assignments.filter((a) => {
    const term = searchTerm.toLowerCase().trim();
    const matchesSearch =
      !term ||
      (a.candidateName || "").toLowerCase().includes(term) ||
      (a.candidateCode || "").toLowerCase().includes(term) ||
      (a.qualification || "").toLowerCase().includes(term) ||
      (a.collegeName || "").toLowerCase().includes(term);

    if (!matchesSearch) return false;
    if (statusFilter === "pending") return !a.existingScore;
    if (statusFilter === "completed") return !!a.existingScore;
    return true;
  });

  const handleOpenExamination = () => {
    if (onOpenExamination) {
      onOpenExamination();
    } else {
      setLocation(user?.role === "doctor" ? "/interviews" : "/doctor");
    }
  };

  const completionPct = stats && stats.totalAssigned > 0
    ? Math.round((stats.totalCompleted / stats.totalAssigned) * 100)
    : 0;

  const circumference = 2 * Math.PI * 52;
  const strokeDashoffset = circumference - (completionPct / 100) * circumference;

  return (
    <div className="min-h-screen bg-slate-50/60 p-4 md:p-8 space-y-8 animate-in fade-in duration-500">

      {/* ── HERO HEADER ─────────────────────────────────────────────── */}
      <div className="relative overflow-hidden rounded-[32px] border border-slate-200 bg-white p-6 md:p-10 shadow-sm">
        <div className="absolute top-0 right-0 w-96 h-96 bg-orange-50/40 rounded-full -mr-24 -mt-24 blur-3xl" />
        <div className="absolute bottom-0 left-0 w-64 h-64 bg-amber-50/30 rounded-full -ml-16 -mb-16 blur-2xl" />
        <div className="relative z-10 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div className="space-y-3">
            <div className="flex items-center gap-2 bg-orange-50 rounded-full px-3.5 py-1 border border-orange-100 w-fit">
              <Stethoscope className="h-3.5 w-3.5 text-orange-600" />
              <span className="text-[10px] font-bold text-orange-800 uppercase tracking-widest">
                Station Evaluation Portal · {stats?.examDate || "Entrance Exam"}
              </span>
            </div>
            <h1 className="text-3xl md:text-4xl font-black tracking-tight text-slate-900 leading-tight">
              {stats?.panelName || "Interview Station"}
            </h1>
            <div className="flex items-center gap-2 flex-wrap pt-1">
              {stats?.roomNumber && (
                <Badge className="bg-[#000080] text-white px-3 py-1 font-bold text-xs uppercase tracking-wider">
                  Room: {stats.roomNumber}
                </Badge>
              )}
              {stats?.examDate && (
                <Badge variant="outline" className="border-indigo-200 text-indigo-700 bg-indigo-50 px-3 py-1 font-bold text-xs">
                  Date: {stats.examDate}
                </Badge>
              )}
              {stats?.specialityName && (
                <Badge variant="outline" className="border-emerald-200 text-emerald-700 bg-emerald-50 px-3 py-1 font-bold text-xs">
                  Specialty: {stats.specialityName}
                </Badge>
              )}
              {stats?.isMindMatterPanel && (
                <Badge className="bg-amber-500 text-white px-3 py-1 font-bold text-xs uppercase">
                  Mind Matters Station (Max 10)
                </Badge>
              )}
              <Badge variant="outline" className="border-slate-300 text-slate-700 bg-slate-50 px-3 py-1 font-bold text-xs">
                Consensus Mark: 1 Score per Station
              </Badge>
            </div>
            <p className="text-sm text-slate-500 font-semibold max-w-xl leading-relaxed">
              Official scoring portal for this interview station. Access candidate dossiers, review diagnostic & surgical experience, and enter consensus marks on behalf of this station.
            </p>
            {stats?.panels && stats.panels.length > 1 && (
              <div className="space-y-2 pt-1">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Switch Station / Panel:</span>
                  {stats.panels.map((p) => (
                    <button
                      key={p.panelId}
                      type="button"
                      onClick={() => setSelectedPanelId(p.panelId)}
                      className={`px-3 py-1 rounded-lg text-[11px] font-bold border transition-all ${
                        stats.panelId === p.panelId
                          ? "bg-indigo-600 text-white border-indigo-700 shadow-xs"
                          : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                      }`}
                    >
                      {p.panelName}{p.roomNumber ? ` (${p.roomNumber})` : ""}{p.examDate ? ` · ${p.examDate}` : ""}{p.isMindMatter ? " [MM]" : p.specialityName ? ` [${p.specialityName}]` : ""}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setSeatMatrixOpen(true)}
              className="h-11 px-5 rounded-xl bg-white border-indigo-200 text-indigo-700 hover:bg-indigo-50 font-bold text-xs uppercase tracking-wider gap-2 shadow-xs shrink-0"
              title="Open Live Seat Matrix & Vacancies"
            >
              <Grid3x3 className="h-4 w-4 text-indigo-600" />
              View Seat Matrix
            </Button>
            <Button
              size="sm"
              onClick={handleOpenExamination}
              className="h-11 px-6 rounded-xl bg-orange-600 hover:bg-orange-700 text-white font-black text-xs uppercase tracking-wider gap-2 shadow-sm shrink-0"
            >
              <Stethoscope className="h-4 w-4" />
              Start Candidate Examination
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => refetch()}
              disabled={isFetching}
              className="h-11 px-4 rounded-xl bg-white border-slate-200 text-slate-700 hover:bg-slate-50 font-bold text-xs uppercase tracking-wider gap-2 shadow-sm shrink-0"
            >
              {isFetching ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            </Button>
          </div>
        </div>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-24 text-slate-400 gap-3">
          <Loader2 className="h-6 w-6 animate-spin text-orange-500" />
          <span className="font-bold text-sm">Loading your dashboard...</span>
        </div>
      ) : !stats?.panelName && stats?.totalAssigned === 0 ? (
        /* No panel assigned */
        <div className="bg-white rounded-[28px] border border-amber-100 p-10 text-center shadow-sm space-y-4">
          <div className="w-16 h-16 bg-amber-50 rounded-2xl flex items-center justify-center mx-auto border border-amber-100">
            <AlertCircle className="h-8 w-8 text-amber-500" />
          </div>
          <div>
            <h3 className="text-lg font-black text-slate-900">No Active Panel Assignment</h3>
            <p className="text-sm text-slate-500 mt-1 max-w-sm mx-auto">
              You haven't been assigned to an active interview panel yet. Please contact the coordinator to get assigned.
            </p>
          </div>
          <div className="flex items-center gap-2 bg-slate-50 rounded-xl p-4 border border-slate-100 max-w-md mx-auto text-left">
            <Info className="h-4 w-4 text-slate-400 flex-shrink-0" />
            <p className="text-xs text-slate-500 font-medium">
              Once assigned, your panel details, candidate queue, and progress metrics will appear here automatically.
            </p>
          </div>
        </div>
      ) : (
        <>
          {/* ── METRICS CARDS ────────────────────────────────────────── */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {[
              {
                icon: <Users className="h-5 w-5 text-slate-600" />,
                label: "Total Candidates",
                value: stats?.totalAssigned ?? 0,
                sub: "Assigned to your panel",
                bg: "bg-slate-50 border-slate-200",
                iconBg: "bg-white border border-slate-200 shadow-inner",
              },
              {
                icon: <CheckCircle2 className="h-5 w-5 text-emerald-600" />,
                label: "Interviews Done",
                value: stats?.totalCompleted ?? 0,
                sub: "Successfully scored",
                bg: "bg-emerald-50/40 border-emerald-100",
                iconBg: "bg-white border border-emerald-100 shadow-inner",
              },
              {
                icon: <Target className="h-5 w-5 text-orange-600" />,
                label: "Remaining",
                value: stats?.remaining ?? 0,
                sub: "Candidates still in queue",
                bg: "bg-orange-50/40 border-orange-100",
                iconBg: "bg-white border border-orange-100 shadow-inner",
              },
              {
                icon: <Clock className="h-5 w-5 text-indigo-600" />,
                label: "Avg. Interview Time",
                value: stats?.avgInterviewMinutes != null ? `${stats.avgInterviewMinutes} min` : "—",
                sub: "Average per candidate",
                bg: "bg-indigo-50/40 border-indigo-100",
                iconBg: "bg-white border border-indigo-100 shadow-inner",
              },
            ].map((m, idx) => (
              <div
                key={idx}
                className={`bg-white rounded-2xl border p-5 shadow-sm flex items-center justify-between gap-4 ${m.bg}`}
              >
                <div className="space-y-1">
                  <span className="text-[10px] font-bold text-slate-500 uppercase tracking-widest">{m.label}</span>
                  <div className="text-3xl font-black text-slate-900 tracking-tight">{m.value}</div>
                  <p className="text-[10px] font-semibold text-slate-400">{m.sub}</p>
                </div>
                <div className={`p-3 rounded-xl flex-shrink-0 ${m.iconBg}`}>{m.icon}</div>
              </div>
            ))}
          </div>

          {/* ── PROGRESS + RECENT ACTIVITY ──────────────────────────── */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

            {/* Progress Ring */}
            <div className="lg:col-span-1 bg-white rounded-[28px] border border-slate-200 shadow-sm p-8 flex flex-col items-center justify-center gap-6">
              <div>
                <h3 className="text-sm font-black uppercase tracking-widest text-slate-900 text-center">Interview Progress</h3>
                <p className="text-xs text-slate-400 font-medium text-center mt-1">Completion rate for today's session</p>
              </div>
              <div className="relative">
                <svg className="w-36 h-36 -rotate-90" viewBox="0 0 120 120">
                  <circle cx="60" cy="60" r="52" fill="none" stroke="#f1f5f9" strokeWidth="12" />
                  <circle
                    cx="60" cy="60" r="52" fill="none"
                    stroke="url(#progressGrad)"
                    strokeWidth="12"
                    strokeLinecap="round"
                    strokeDasharray={circumference}
                    strokeDashoffset={strokeDashoffset}
                    style={{ transition: "stroke-dashoffset 1s ease" }}
                  />
                  <defs>
                    <linearGradient id="progressGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                      <stop offset="0%" stopColor="#f97316" />
                      <stop offset="100%" stopColor="#f59e0b" />
                    </linearGradient>
                  </defs>
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <span className="text-3xl font-black text-slate-900">{completionPct}%</span>
                  <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider">Complete</span>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 w-full text-center">
                <div className="bg-emerald-50 rounded-xl p-3 border border-emerald-100">
                  <p className="text-lg font-black text-emerald-700">{stats?.totalCompleted ?? 0}</p>
                  <p className="text-[9px] font-bold text-emerald-500 uppercase tracking-wider">Done</p>
                </div>
                <div className="bg-orange-50 rounded-xl p-3 border border-orange-100">
                  <p className="text-lg font-black text-orange-700">{stats?.remaining ?? 0}</p>
                  <p className="text-[9px] font-bold text-orange-500 uppercase tracking-wider">Left</p>
                </div>
              </div>
            </div>

            {/* Recent Scored Candidates */}
            <div className="lg:col-span-2 bg-white rounded-[28px] border border-slate-200 shadow-sm overflow-hidden">
              <div className="p-6 border-b border-slate-100 flex items-center justify-between">
                <div>
                  <h3 className="font-black text-sm uppercase tracking-widest text-slate-900 flex items-center gap-2">
                    <CalendarCheck className="h-4 w-4 text-orange-500" />
                    Recently Scored Candidates
                  </h3>
                  <p className="text-xs text-slate-400 font-medium mt-0.5">Your last 5 completed interview evaluations</p>
                </div>
                <Badge className="bg-orange-100 text-orange-700 border-none font-bold h-7 px-3 text-[10px] uppercase rounded-full">
                  {stats?.recentlyScoredCandidates?.length ?? 0} Recent
                </Badge>
              </div>

              {!stats?.recentlyScoredCandidates?.length ? (
                <div className="flex flex-col items-center justify-center py-14 gap-3 bg-slate-50/50">
                  <Award className="h-9 w-9 text-slate-300" />
                  <div className="text-center">
                    <p className="font-bold text-slate-700 text-sm">No scored candidates yet</p>
                    <p className="text-xs text-slate-400 mt-0.5">Scores will appear here once you complete interviews</p>
                  </div>
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {stats.recentlyScoredCandidates.map((c) => (
                    <div
                      key={c.id}
                      onClick={() => setSelectedCandidateId(c.candidateId)}
                      className="flex items-center justify-between px-6 py-4 hover:bg-slate-50/80 transition-colors cursor-pointer group"
                    >
                      <div className="flex items-center gap-4">
                        <div className="w-9 h-9 rounded-full bg-gradient-to-br from-orange-400 to-amber-500 text-white flex items-center justify-center font-black text-xs flex-shrink-0 shadow-sm group-hover:scale-105 transition-transform">
                          {c.candidateName.substring(0, 2).toUpperCase()}
                        </div>
                        <div>
                          <p className="font-extrabold text-sm text-slate-900 group-hover:text-orange-600 transition-colors">{c.candidateName}</p>
                          <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider font-mono mt-0.5">
                            {c.candidateCode}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-3">
                        <div className="text-right">
                          <p className="text-lg font-black text-slate-900">{c.score}</p>
                          <p className="text-[9px] font-bold text-slate-400 uppercase tracking-wider">Score</p>
                        </div>
                        {c.scoredAt && (
                          <Badge className="bg-slate-100 text-slate-600 border-none font-bold text-[9px] uppercase rounded-full h-6 px-2.5">
                            {new Date(c.scoredAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}
                          </Badge>
                        )}
                        <Badge className="bg-emerald-100 text-emerald-700 border-none font-bold text-[9px] uppercase rounded-full h-6 px-2.5">
                          <CheckCircle2 className="h-3 w-3 mr-0.5" />
                          Done
                        </Badge>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* ── STATION CANDIDATE ROSTER ──────────────────────────── */}
          <div className="bg-white rounded-[28px] border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-6 border-b border-slate-100 flex flex-col md:flex-row items-start md:items-center justify-between gap-4 bg-slate-50/50">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="font-black text-base uppercase tracking-wider text-slate-900 flex items-center gap-2">
                    <Users className="h-5 w-5 text-orange-600" />
                    Station Candidate Roster — {stats?.specialityName || stats?.panelName || "Speciality"}
                  </h3>
                  <Badge className="bg-indigo-100 text-indigo-800 border-indigo-200 text-xs font-black">
                    {assignments.length} Total Applicants
                  </Badge>
                </div>
                <p className="text-xs text-slate-500 font-medium mt-1">
                  Candidates who applied for this specialization. Click &ldquo;Examine &amp; Enter Score&rdquo; to review dossier and submit consensus mark.
                </p>
              </div>

              {/* Filters & Search */}
              <div className="flex items-center gap-2.5 flex-wrap w-full md:w-auto">
                {/* Search */}
                <div className="relative flex-1 sm:w-64">
                  <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <Input
                    placeholder="Search candidate, roll no..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="h-11 pl-9 text-sm rounded-xl border-slate-200 bg-white font-medium"
                  />
                </div>

                {/* Status Toggle Buttons */}
                <div className="flex items-center bg-slate-200/80 p-1 rounded-xl border border-slate-200 gap-1">
                  <button
                    type="button"
                    onClick={() => setStatusFilter("all")}
                    className={`min-h-[40px] px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all ${
                      statusFilter === "all"
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    All ({assignments.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setStatusFilter("pending")}
                    className={`min-h-[40px] px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all ${
                      statusFilter === "pending"
                        ? "bg-amber-500 text-white shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Pending ({pendingAssignmentsCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setStatusFilter("completed")}
                    className={`min-h-[40px] px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all ${
                      statusFilter === "completed"
                        ? "bg-emerald-600 text-white shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Evaluated ({completedAssignmentsCount})
                  </button>
                </div>
              </div>
            </div>

            {/* Candidates Table */}
            {assignmentsLoading ? (
              <div className="flex items-center justify-center py-16 text-slate-400 gap-2">
                <Loader2 className="h-5 w-5 animate-spin text-orange-500" />
                <span className="text-xs font-bold">Loading candidate roster for this station...</span>
              </div>
            ) : filteredAssignments.length === 0 ? (
              <div className="text-center py-16 bg-slate-50/30">
                <Users className="h-10 w-10 text-slate-300 mx-auto mb-2" />
                <p className="font-bold text-slate-700 text-sm">
                  {searchTerm || statusFilter !== "all" ? "No matching candidates found" : "No candidates listed for this speciality yet"}
                </p>
                <p className="text-xs text-slate-400 mt-1">
                  {searchTerm || statusFilter !== "all" ? "Try clearing search or filters" : "Candidates who apply for this speciality will appear here automatically"}
                </p>
              </div>
            ) : (
              <>
                {/* Tablet / Touch Card View (Lenovo Tablet Friendly) */}
                <div className="xl:hidden divide-y divide-slate-100 bg-white">
                  {filteredAssignments.map((c) => {
                    const isDone = !!c.existingScore;
                    return (
                      <div key={`card-${c.candidateId}`} className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors">
                        <div className="flex items-center gap-3.5 min-w-0">
                          {c.photoUrl ? (
                            <img
                              src={c.photoUrl}
                              alt={c.candidateName}
                              className="w-14 h-14 rounded-2xl object-cover border-2 border-slate-200 shadow-2xs shrink-0"
                              onError={(e) => { (e.target as HTMLElement).style.display = 'none'; }}
                            />
                          ) : (
                            <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-indigo-500 to-indigo-700 text-white font-black text-base flex items-center justify-center shadow-2xs shrink-0">
                              {c.candidateName.substring(0, 2).toUpperCase()}
                            </div>
                          )}
                          <div className="min-w-0 space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <p className="font-black text-slate-900 text-base leading-snug truncate">
                                {c.candidateName}
                              </p>
                              <span className="font-mono font-bold text-xs bg-slate-100 text-slate-800 px-2.5 py-0.5 rounded-lg border border-slate-200">
                                {c.candidateCode}
                              </span>
                            </div>
                            <p className="text-xs text-slate-600 font-semibold truncate">
                              {c.qualification || "MBBS / MS / DNB"}{c.collegeName ? ` · ${c.collegeName}` : ""}
                            </p>
                            <div className="flex items-center gap-2 flex-wrap pt-0.5">
                              <Badge variant="outline" className="text-[11px] font-bold border-indigo-200 text-indigo-700 bg-indigo-50/60">
                                {c.specialityName || stats?.specialityName || "Applied Speciality"}
                              </Badge>
                              {isDone ? (
                                <Badge className="bg-emerald-100 text-emerald-800 border border-emerald-300 font-black text-xs px-2.5 py-0.5">
                                  <CheckCircle2 className="h-3.5 w-3.5 mr-1" />
                                  {c.existingScore.score} / {stats?.isMindMatterPanel ? 10 : 50}
                                </Badge>
                              ) : (
                                <Badge variant="outline" className="bg-amber-50 text-amber-800 border-amber-300 font-bold text-xs px-2.5 py-0.5">
                                  Pending Score
                                </Badge>
                              )}
                            </div>
                          </div>
                        </div>

                        <Button
                          onClick={() => setSelectedCandidateId(c.candidateId)}
                          className={`min-h-[48px] px-5 rounded-2xl text-sm font-black gap-2 shadow-sm shrink-0 w-full sm:w-auto ${
                            isDone
                              ? "bg-indigo-600 hover:bg-indigo-700 text-white"
                              : "bg-orange-600 hover:bg-orange-700 text-white"
                          }`}
                        >
                          <Stethoscope className="h-4 w-4" />
                          {isDone ? "Review / Edit Score" : "Examine & Enter Score"}
                        </Button>
                      </div>
                    );
                  })}
                </div>

                {/* Desktop Table View */}
                <div className="hidden xl:block overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-slate-100/70 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                        <th className="text-left px-5 py-3">Candidate</th>
                        <th className="text-left px-4 py-3">Candidate Code</th>
                        <th className="text-left px-4 py-3">Qualification / College</th>
                        <th className="text-left px-4 py-3">Speciality Applied</th>
                        <th className="text-center px-4 py-3">Status / Score</th>
                        <th className="text-right px-5 py-3">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {filteredAssignments.map((c) => {
                        const isDone = !!c.existingScore;
                        return (
                          <tr key={c.candidateId} className="hover:bg-slate-50/70 transition-colors">
                            <td className="px-5 py-3.5">
                              <div className="flex items-center gap-3">
                                {c.photoUrl ? (
                                  <img
                                    src={c.photoUrl}
                                    alt={c.candidateName}
                                    className="w-10 h-10 rounded-full object-cover border border-slate-200 shadow-2xs"
                                    onError={(e) => { (e.target as HTMLElement).style.display = 'none'; }}
                                  />
                                ) : (
                                  <div className="w-10 h-10 rounded-full bg-gradient-to-br from-indigo-500 to-indigo-700 text-white font-black text-xs flex items-center justify-center shadow-2xs">
                                    {c.candidateName.substring(0, 2).toUpperCase()}
                                  </div>
                                )}
                                <div>
                                  <p className="font-bold text-slate-900 text-sm leading-snug">
                                    {c.candidateName}
                                  </p>
                                  <p className="text-[11px] text-slate-500 font-medium">
                                    {c.email} {c.phone ? `· ${c.phone}` : ""}
                                  </p>
                                </div>
                              </div>
                            </td>
                            <td className="px-4 py-3.5">
                              <span className="font-mono font-bold text-xs bg-slate-100 text-slate-800 px-2 py-0.5 rounded-md border border-slate-200">
                                {c.candidateCode}
                              </span>
                            </td>
                            <td className="px-4 py-3.5">
                              <p className="font-bold text-slate-800">{c.qualification || "MBBS / MS / DNB"}</p>
                              <p className="text-[11px] text-slate-500 truncate max-w-xs">{c.collegeName || "—"}</p>
                            </td>
                            <td className="px-4 py-3.5">
                              <Badge variant="outline" className="text-[10px] font-bold border-indigo-200 text-indigo-700 bg-indigo-50/60">
                                {c.specialityName || stats?.specialityName || "Applied Speciality"}
                              </Badge>
                            </td>
                            <td className="px-4 py-3.5 text-center">
                              {isDone ? (
                                <Badge className="bg-emerald-100 text-emerald-800 border border-emerald-300 font-black text-xs px-2.5 py-1">
                                  <CheckCircle2 className="h-3 w-3 mr-1" />
                                  {c.existingScore.score} / {stats?.isMindMatterPanel ? 10 : 50}
                                </Badge>
                              ) : (
                                <Badge variant="outline" className="bg-amber-50 text-amber-800 border-amber-300 font-bold text-[11px] px-2.5 py-0.5">
                                  Pending
                                </Badge>
                              )}
                            </td>
                            <td className="px-5 py-3.5 text-right">
                              <Button
                                size="sm"
                                onClick={() => setSelectedCandidateId(c.candidateId)}
                                className={`min-h-[40px] px-4 rounded-xl text-xs font-bold gap-1.5 shadow-2xs ${
                                  isDone
                                    ? "bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200"
                                    : "bg-orange-600 hover:bg-orange-700 text-white font-black"
                                }`}
                              >
                                <Stethoscope className="h-3.5 w-3.5" />
                                {isDone ? "Review / Edit Score" : "Examine & Enter Score"}
                              </Button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>

          {/* ── INFO BANNER ──────────────────────────────────────────── */}
          <div className="bg-gradient-to-br from-slate-900 via-slate-850 to-slate-900 rounded-[28px] p-6 text-white shadow-md relative overflow-hidden border border-white/10">
            <div className="absolute top-0 right-0 w-48 h-48 bg-orange-500/10 rounded-full -mr-16 -mt-16 blur-2xl" />
            <div className="relative z-10 flex flex-col md:flex-row items-start md:items-center justify-between gap-5">
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 bg-orange-500/20 border border-orange-500/30 rounded-2xl flex items-center justify-center flex-shrink-0 text-orange-400">
                  <Stethoscope className="h-6 w-6" />
                </div>
                <div>
                  <h4 className="font-black text-base uppercase tracking-wider">Candidate Examination & Scoring</h4>
                  <p className="text-xs text-slate-300 font-medium mt-0.5 leading-relaxed max-w-2xl">
                    View complete candidate dossiers (UG/PG qualifications, surgical skills, LORs) and submit mandatory Psychometry marks along with applied specialization viva scores.
                  </p>
                </div>
              </div>
              <Button
                onClick={handleOpenExamination}
                className="bg-orange-600 hover:bg-orange-700 text-white font-black text-xs uppercase tracking-wider px-5 h-10 rounded-xl shrink-0 gap-2"
              >
                Go to Full Queue View
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>

          <CandidateExamDialog
            candidateId={selectedCandidateId}
            open={!!selectedCandidateId}
            onClose={() => setSelectedCandidateId(null)}
            stationName={stats?.panelName ?? null}
            roomNumber={stats?.roomNumber ?? null}
            panelSpecialityId={stats?.specialityId ?? null}
            panelSpecialityName={stats?.specialityName ?? null}
            isMindMatterPanel={stats?.isMindMatterPanel ?? false}
            marksEntryEnabled={stats?.marksEntryEnabled ?? true}
            isDoctorView={true}
            onSaved={() => {
              refetch();
              refetchAssignments();
            }}
          />

          <SeatMatrixModal
            open={seatMatrixOpen}
            onClose={() => setSeatMatrixOpen(false)}
          />
        </>
      )}
    </div>
  );
}
