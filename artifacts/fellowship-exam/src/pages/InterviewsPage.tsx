import { useState, useEffect } from "react";
import { fmtDate, fmtTime } from "../lib/dateUtils";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { useAuth } from "../contexts/AuthContext";
import { useProgram } from "../contexts/ProgramContext";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "../components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select";
import { Badge } from "../components/ui/badge";
import {
  Stethoscope, UserPlus, Trash2, Star, Activity, RadioTower,
  LayoutGrid, Plus, Settings, Users, ArrowRight, CheckCircle2,
  Clock, DoorOpen, UserCheck, X, FileText, Loader2,
  GripVertical, ExternalLink, ShieldAlert,
  AlertTriangle, HelpCircle, Grid3x3, Sparkles, Calendar, Award, UserX
} from "lucide-react";
import { useToast } from "../hooks/use-toast";
import { getCleanObjectPath } from "../lib/utils";
import { CandidateExamDialog } from "../components/CandidateExamDialog";
import { SeatMatrixModal } from "../components/SeatMatrixModal";
import { McqMarksTab } from "../components/McqMarksTab";
import { MarksBreakdownTab } from "../components/MarksBreakdownTab";
import { getSpecialityRubric, FELLOWSHIP_TOTAL_MAX } from "../lib/rubrics";

interface DoctorRow {
  doctorId: number; doctorName: string; doctorEmail: string;
  unitId: number | null; unitName: string | null;
  assignments: { id: number; candidateId: number; candidateName: string; candidateCode: string; scheduledAt: string | null; status: string; score: number | null; }[];
}

interface Candidate {
  id: number;
  candidateCode: string;
  fullName: string;
  status: string;
  mcqScore?: number | null;
  psychometricScore?: number | null;
  applications?: any[];
  specializations?: string[];
}

interface ScoreEntry {
  id: number; candidateId: number; candidateName: string; candidateCode: string;
  doctorId: number; doctorName: string; score: number; remarks: string | null; submittedAt: string; totalMarks?: number;
  specialityId?: number | null;
  specialityName?: string | null;
  isMindMatter?: boolean;
}

interface DoctorAssignment {
  id: number; candidateId: number; candidateCode: string; candidateName: string;
  isAbsent?: boolean;
  mcqScore?: number | null;
  mcqScoresBySpec?: Record<number, number>;
  mcqMax?: number;
  vivaMax?: number;
  totalMax?: number;
  status: string; scheduledAt: string | null;
  existingScore: { id: number; score: number; remarks: string | null; submittedAt: string } | null;
  batchId?: number;
  specialityId?: number | null;
  specialityName?: string;
  examDate?: string | null;
  candidateExamDates?: string[];
  submissionId?: number | null;
  photoUrl?: string | null;
  email?: string;
  phone?: string;
  qualification?: string;
  pgQualifications?: string;
  collegeName?: string;
}

interface PanelEntry {
  doctorId: number; doctorName: string; doctorEmail: string;
  unitId: number | null; unitName: string | null;
  isEngaged: boolean; engagedSince: string | null;
  currentCandidateId: number | null; currentCandidateName: string | null; currentCandidateCode: string | null;
  updatedAt: string;
}

interface PanelMember { doctorId: number; doctorName: string; doctorEmail: string; isMain: boolean; marksEntryEnabled?: boolean; }
interface Panel {
  id: number; name: string; roomNumber: string; programId: number | null;
  specialityId?: number | null;
  isActive: boolean; createdAt: string; members: PanelMember[];
  isMindMatter?: boolean;
  examDate?: string | null;
}

interface QueueEntry {
  id: number; panelId: number; candidateId: number; candidateName: string; candidateCode: string;
  queuePosition: number; status: string; calledAt: string | null; createdAt: string;
}

interface DoctorUser { id: number; fullName: string; email: string; role: string; }

export default function InterviewsPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const isCoordinator = user?.role === "central_exam_coordinator" || user?.role === "exam_coordinator" || user?.role === "unit_coordinator";
  const isAdmin = user?.role === "super_admin" || user?.role === "program_admin";
  const isDoctor = user?.role === "doctor";

  if (isDoctor) return <DoctorView toast={toast} qc={qc} />;
  if (isCoordinator || isAdmin) return <AdminView toast={toast} qc={qc} isCEC={isCoordinator} />;
  return null;
}

export function DoctorPortalView() {
  const { toast } = useToast();
  const qc = useQueryClient();
  return <DoctorView toast={toast} qc={qc} />;
}

/* ─── Doctor View ─── */
export function DoctorView({ toast, qc }: { toast: ReturnType<typeof import("../hooks/use-toast").useToast>["toast"]; qc: ReturnType<typeof useQueryClient> }) {
  const { user } = useAuth();
  const [selectedDoctorPanelId, setSelectedDoctorPanelId] = useState<number | null>(null);
  const [dossierOpen, setDossierOpen] = useState<DoctorAssignment | null>(null);
  const [scoreOpen, setScoreOpen] = useState<DoctorAssignment | null>(null);
  const [examCandidateId, setExamCandidateId] = useState<number | null>(null);
  const [seatMatrixOpen, setSeatMatrixOpen] = useState(false);
  const [activeDossierTab, setActiveDossierTab] = useState<"profile" | "pdf" | "lors" | "docs">("profile");
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "pending" | "completed">("all");
  const [interviewDateFilter, setInterviewDateFilter] = useState<"all" | "07.12.2026" | "08.12.2026">("all");
  const [score, setScore] = useState("");
  const [remarks, setRemarks] = useState("");

  const { data: assignments = [] } = useQuery<DoctorAssignment[]>({
    queryKey: ["doctor-assignments", selectedDoctorPanelId],
    queryFn: () => api.get<DoctorAssignment[]>(
      selectedDoctorPanelId ? `/interviews/assignments?panelId=${selectedDoctorPanelId}` : "/interviews/assignments"
    ),
    refetchInterval: 8000,
  });

  const { data: candDetails, isLoading: candLoading } = useQuery<any>({
    queryKey: ["candidate-details", dossierOpen?.candidateId ?? scoreOpen?.candidateId],
    queryFn: () => api.get(`/candidates/${dossierOpen?.candidateId ?? scoreOpen?.candidateId}`),
    enabled: !!(dossierOpen?.candidateId ?? scoreOpen?.candidateId),
  });

  const { data: specialities = [] } = useQuery<{ id: number; name: string; code: string }[]>({
    queryKey: ["specialities"],
    queryFn: () => api.get("/specialities"),
  });

  // myStatus now includes isMindMatter directly from /panel/my-status
  const { data: myStatus } = useQuery<{
    isEngaged: boolean; currentCandidateId: number | null;
    currentCandidateName: string | null; currentCandidateCode: string | null;
    panelId: number | null; panelName: string | null; roomNumber: string | null;
    examDate?: string | null;
    specialityId: number | null; specialityName: string | null;
    isMindMatter: boolean;
    isMain?: boolean;
    marksEntryEnabled?: boolean;
    panels?: Array<{
      panelId: number;
      panelName: string;
      roomNumber: string;
      examDate?: string | null;
      specialityId: number | null;
      specialityName: string | null;
      isMindMatter: boolean;
      marksEntryEnabled: boolean;
    }>;
  }>({
    queryKey: ["panel-my-status", selectedDoctorPanelId],
    queryFn: () => api.get(
      selectedDoctorPanelId ? `/panel/my-status?panelId=${selectedDoctorPanelId}` : "/panel/my-status"
    ),
    refetchInterval: 8000,
  });

  // True only when the doctor is assigned to an active Mind Matter panel
  const isMindMatterDoctor = myStatus?.isMindMatter === true;

  const toggleStatus = useMutation({
    mutationFn: (body: { isEngaged: boolean; candidateId?: number | null }) => api.patch("/panel/status", body),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["panel-my-status"] }); },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const toggleAbsentMutation = useMutation({
    mutationFn: ({ candidateId, isAbsent }: { candidateId: number; isAbsent: boolean }) =>
      api.patch<{ success: boolean; isAbsent: boolean }>(`/candidates/${candidateId}/absent`, {
        isAbsent,
        reason: isAbsent ? "Marked Absent at Interview Station (Super Admin)" : undefined,
      }),
    onSuccess: (res) => {
      toast({
        title: res.isAbsent ? "Candidate Marked Absent" : "Candidate Restored to Present",
        description: res.isAbsent ? "Marks entry disabled for this absent candidate." : "Candidate restored for interview.",
      });
      qc.invalidateQueries({ queryKey: ["doctor-assignments"] });
      qc.invalidateQueries({ queryKey: ["candidates"] });
      qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
    },
    onError: (e: any) => toast({ title: "Failed", description: e?.response?.data?.error || e.message, variant: "destructive" }),
  });

  const submitScore = useMutation({
    mutationFn: ({ candidateId, score, remarks }: { candidateId: number; score: number; remarks: string }) =>
      api.post("/interviews/scores", {
        candidateId,
        score,
        remarks,
        panelId: myStatus?.panelId ?? selectedDoctorPanelId ?? undefined,
        specialityId: isMindMatterDoctor ? null : (myStatus?.specialityId ?? undefined),
      }),
    onSuccess: (_data, variables) => {
      const panelType = isMindMatterDoctor ? "Mind Matter" : "VIVA";
      const activeSpecNameForToast = scoreOpen?.specialityName ?? dossierOpen?.specialityName ?? myStatus?.specialityName;
      const maxVal = isMindMatterDoctor ? 10 : getSpecialityRubric(activeSpecNameForToast).vivaMax;
      const candidateName = scoreOpen?.candidateName ?? dossierOpen?.candidateName ?? "Candidate";
      toast({ title: `${panelType} Score Saved`, description: `${candidateName} — ${variables.score}/${maxVal} recorded successfully.` });
      qc.invalidateQueries({ queryKey: ["doctor-assignments"] });
      qc.invalidateQueries({ queryKey: ["panel-my-status"] });
      setScoreOpen(null);
      setScore("");
      setRemarks("");
    },
    onError: (e: any) => {
      const msg = e.response?.data?.error ?? e.message;
      toast({ title: "Failed to submit score", description: msg, variant: "destructive" });
    },
  });

  const isEngaged = myStatus?.isEngaged ?? false;

  const handleInterviewDateChange = (val: "all" | "07.12.2026" | "08.12.2026") => {
    setInterviewDateFilter(val);
    if (val !== "all" && myStatus?.panels?.length) {
      const currentPanelObj = myStatus.panels.find((p) => p.panelId === myStatus.panelId);
      if (currentPanelObj && currentPanelObj.examDate && currentPanelObj.examDate !== val) {
        const matchingPanel = myStatus.panels.find((p) => p.examDate === val);
        if (matchingPanel) {
          setSelectedDoctorPanelId(matchingPanel.panelId);
        }
      }
    }
  };

  const matchesInterviewDate = (a: DoctorAssignment) => {
    if (interviewDateFilter === "all") return true;
    if (Array.isArray(a.candidateExamDates) && a.candidateExamDates.length > 0) {
      return a.candidateExamDates.includes(interviewDateFilter);
    }
    const specLower = (a.specialityName ?? "").toLowerCase();
    const isRetina = specLower.includes("retina") || /\bvr\b|\bmr\b/i.test(specLower);
    return interviewDateFilter === "07.12.2026" ? isRetina : !isRetina;
  };

  const dateFilteredAssignments = assignments.filter(matchesInterviewDate);
  const pendingCount = dateFilteredAssignments.filter(a => !a.existingScore).length;
  const completedCount = dateFilteredAssignments.filter(a => !!a.existingScore).length;

  // Filter assignments by interview date, search term and status
  const filteredAssignments = dateFilteredAssignments.filter(a => {
    const matchesSearch =
      a.candidateName.toLowerCase().includes(searchTerm.toLowerCase()) ||
      a.candidateCode.toLowerCase().includes(searchTerm.toLowerCase()) ||
      (a.specialityName ?? "").toLowerCase().includes(searchTerm.toLowerCase());
    
    if (!matchesSearch) return false;
    if (statusFilter === "pending") return !a.existingScore;
    if (statusFilter === "completed") return !!a.existingScore;
    return true;
  });

  return (
    <div className="p-6 space-y-6">
      {/* Active Panel Engagement Card */}
      <Card className={`border-2 ${isEngaged ? "border-red-400 bg-red-50/50 dark:bg-red-950/20" : "border-green-400 bg-green-50/50 dark:bg-green-950/20"}`}>
        <CardContent className="flex items-center justify-between py-4 flex-wrap gap-3">
          <div className="flex items-center gap-3">
            <div className={`h-3 w-3 rounded-full animate-pulse ${isEngaged ? "bg-red-500" : "bg-green-500"}`} />
            <div>
              <p className={`font-semibold ${isEngaged ? "text-red-700 dark:text-red-400" : "text-green-700 dark:text-green-400"}`}>
                {isEngaged ? "Engaged — Interview in Progress" : "Free — Available"}
              </p>
              {myStatus?.panelName && (
                <p className="text-xs text-muted-foreground mt-0.5">
                  Panel: <strong>{myStatus.panelName}</strong> · Room {myStatus.roomNumber}
                  {myStatus.specialityName && (
                    <span className="ml-1 text-primary font-medium">({myStatus.specialityName})</span>
                  )}
                  {isMindMatterDoctor && (
                    <Badge className="ml-2 text-[9px] bg-amber-100 text-amber-700 border-amber-200 h-4 px-1.5 font-black uppercase">Mind Matter</Badge>
                  )}
                </p>
              )}
              {myStatus?.panels && (myStatus.panels.length > 1 || (user?.role !== "doctor" && myStatus.panels.length >= 1)) && (
                <div className="flex items-center gap-1.5 flex-wrap mt-2">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Switch Panel:</span>
                  {myStatus.panels
                    .filter((p) => interviewDateFilter === "all" || !p.examDate || p.examDate === interviewDateFilter)
                    .map((p) => {
                    const isActivePanel = myStatus.panelId === p.panelId;
                    const dateShort = p.examDate === "07.12.2026" ? "7th" : p.examDate === "08.12.2026" ? "8th" : p.examDate;
                    return (
                      <button
                        key={p.panelId}
                        type="button"
                        onClick={() => setSelectedDoctorPanelId(p.panelId)}
                        className={`px-2 py-0.5 rounded-md text-[11px] font-bold border transition-all ${
                          isActivePanel
                            ? "bg-indigo-600 text-white border-indigo-700 shadow-2xs"
                            : "bg-white text-slate-700 border-slate-300 hover:bg-slate-50"
                        }`}
                      >
                        {p.panelName}{p.isMindMatter ? " (MM)" : p.specialityName ? ` (${p.specialityName})` : ""}{dateShort ? ` · ${dateShort}` : ""}
                      </button>
                    );
                  })}
                </div>
              )}
              {isEngaged && myStatus?.currentCandidateName && (
                <p className="text-xs text-muted-foreground mt-0.5">
                  Candidate: <strong>{myStatus.currentCandidateName}</strong> ({myStatus.currentCandidateCode})
                </p>
              )}
            </div>
          </div>
          <Button
            variant={isEngaged ? "destructive" : "default"} size="sm" className="gap-2"
            disabled={toggleStatus.isPending}
            onClick={() => toggleStatus.mutate({ isEngaged: !isEngaged, candidateId: isEngaged ? null : undefined })}
          >
            <RadioTower className="h-4 w-4" />
            {isEngaged ? "Mark as Free" : "Mark as Engaged"}
          </Button>
        </CardContent>
      </Card>

      {/* Explanatory Panel Banner (Mind Matter Universal Roster vs Specialty Panel) */}
      {isMindMatterDoctor ? (
        <div className="p-4 rounded-2xl bg-amber-50 border border-amber-300 flex items-start gap-3 shadow-xs">
          <Sparkles className="h-5 w-5 text-amber-600 mt-0.5 shrink-0" />
          <div>
            <p className="font-bold text-amber-950 text-xs uppercase tracking-wider">
              Mind Matter Station — Universal Cohort Roster
            </p>
            <p className="text-[11px] text-amber-800 font-medium mt-0.5 leading-relaxed">
              All candidates across the cohort are displayed below without pre-assigned queue limits. As students finish other stations, the next available student is sent to Mind Matter. <strong>Only 1 doctor from the Mind Matter panel enters the single mark (Max 10).</strong>
            </p>
          </div>
        </div>
      ) : (
        <div className="p-4 rounded-2xl bg-indigo-50 border border-indigo-200 flex items-start gap-3 shadow-xs">
          <Stethoscope className="h-5 w-5 text-indigo-600 mt-0.5 shrink-0" />
          <div>
            <p className="font-bold text-indigo-950 text-xs uppercase tracking-wider">
              Specialty Interview Panel — Consensus Score Entry
            </p>
            <p className="text-[11px] text-indigo-800 font-medium mt-0.5 leading-relaxed">
              {(() => {
                const panelVivaMax = getSpecialityRubric(myStatus?.specialityName).vivaMax;
                return (
                  <>
                    Doctors on this panel interview candidates together. <strong>One doctor enters the single consensus mark (Max {panelVivaMax})</strong> on behalf of the panel. No multi-doctor averaging is needed. Click &ldquo;Examine &amp; Score&rdquo; to view the candidate&rsquo;s prominent photograph and complete credentials.
                  </>
                );
              })()}
            </p>
          </div>
        </div>
      )}

      {/* Header and Filter Controls */}
      <div className="flex items-center justify-between flex-wrap gap-4">
        <div>
          <h1 className="text-2xl font-bold font-mono">My Interview Assignments</h1>
          <div className="flex items-center gap-2 mt-1.5 flex-wrap">
            {isMindMatterDoctor ? (
              <Badge className={`border text-[10px] font-black uppercase tracking-wider px-2 py-0.5 ${
                myStatus?.marksEntryEnabled 
                  ? "bg-amber-100 text-amber-800 border-amber-300" 
                  : "bg-slate-100 text-slate-800 border-slate-350"
              }`}>
                {myStatus?.marksEntryEnabled 
                  ? "Mind Matter Panel — Score Entry Enabled (Max 10 Marks)" 
                  : "Mind Matter Panel — View Only"}
              </Badge>
            ) : (
              <Badge className={`border text-[10px] font-black uppercase tracking-wider px-2 py-0.5 ${
                myStatus?.marksEntryEnabled 
                  ? "bg-emerald-100 text-emerald-800 border-emerald-300" 
                  : "bg-slate-100 text-slate-800 border-slate-350"
              }`}>
                {myStatus?.marksEntryEnabled 
                  ? `VIVA Panel — Score Entry Enabled (Max ${getSpecialityRubric(myStatus?.specialityName).vivaMax} Marks)` 
                  : "VIVA Panel — View Only"}
              </Badge>
            )}

            {/* Filter Pills */}
            <div className="flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200 text-xs">
              <button
                type="button"
                onClick={() => setStatusFilter("all")}
                className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all ${
                  statusFilter === "all" ? "bg-white text-slate-900 shadow-xs" : "text-slate-600 hover:text-slate-900"
                }`}
              >
                All ({dateFilteredAssignments.length})
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter("pending")}
                className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all ${
                  statusFilter === "pending" ? "bg-white text-amber-900 shadow-xs" : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Pending ({pendingCount})
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter("completed")}
                className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all ${
                  statusFilter === "completed" ? "bg-white text-emerald-900 shadow-xs" : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Scored ({completedCount})
              </button>
            </div>
          </div>
          <p className="text-muted-foreground text-xs mt-1.5">{dateFilteredAssignments.length} candidates for selected date · {filteredAssignments.length} shown</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {/* Interview Date Dropdown (7th / 8th) */}
          <Select value={interviewDateFilter} onValueChange={(v) => handleInterviewDateChange(v as "all" | "07.12.2026" | "08.12.2026")}>
            <SelectTrigger className="h-9 w-[210px] rounded-xl border-indigo-200 bg-white text-xs font-bold text-slate-800 shadow-2xs">
              <div className="flex items-center gap-1.5">
                <Calendar className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
                <SelectValue placeholder="Interview Date" />
              </div>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Dates (7th &amp; 8th Dec)</SelectItem>
              <SelectItem value="07.12.2026">7th Dec (07.12.2026 · Retina)</SelectItem>
              <SelectItem value="08.12.2026">8th Dec (08.12.2026 · Anterior)</SelectItem>
            </SelectContent>
          </Select>

          {/* Search Box */}
          <Input
            placeholder="Search by name, code..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="h-9 w-52 text-xs rounded-xl border-slate-200 bg-slate-50 font-semibold"
          />
          <Button
            variant="outline"
            onClick={() => setSeatMatrixOpen(true)}
            className="gap-2 border-indigo-200 text-indigo-750 hover:bg-indigo-50 font-bold h-9 px-4 rounded-xl text-xs uppercase tracking-wider shadow-sm"
            title="View Live Fellowship Seat Matrix & Vacancies"
          >
            <Grid3x3 className="h-4 w-4 text-indigo-600" /> Seat Matrix
          </Button>
          {assignments.length > 0 && (
            <Button
              variant="outline"
              onClick={() => window.open(`/api/interviews/my-scores/export?token=${localStorage.getItem("fellowship_token")}`, "_blank")}
              className="gap-2 border-slate-200 text-slate-700 hover:bg-slate-50 font-bold h-9 px-4 rounded-xl text-xs uppercase tracking-wider shadow-sm"
            >
              <FileText className="h-4 w-4 text-slate-500" /> Export
            </Button>
          )}
        </div>
      </div>

      {assignments.length === 0 ? (
        <div className="text-center py-16">
          <Stethoscope className="h-12 w-12 mx-auto text-muted-foreground/40 mb-3" />
          <p className="text-muted-foreground">No candidates assigned yet</p>
        </div>
      ) : (
        <Card>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b bg-muted/40">
                  <tr>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Candidate</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Code</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">MCQ</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Scheduled</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Score Status</th>
                    <th className="text-right px-4 py-3 font-medium text-muted-foreground">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredAssignments.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="text-center py-10 text-muted-foreground text-xs font-semibold">
                        No candidates match your search or filter.
                      </td>
                    </tr>
                  ) : filteredAssignments.map((a) => (
                    <tr key={a.id} className="border-b last:border-0 hover:bg-muted/20">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          {/* Candidate Photo Thumbnail */}
                          <div className="h-11 w-11 rounded-xl overflow-hidden bg-slate-100 border border-slate-200 shrink-0 flex items-center justify-center font-bold text-slate-500 shadow-2xs">
                            {a.photoUrl ? (
                              <img
                                src={a.photoUrl.startsWith("http") || a.photoUrl.startsWith("data:") ? a.photoUrl : `/api/storage${getCleanObjectPath(a.photoUrl)}?token=${localStorage.getItem("fellowship_token")}`}
                                alt={a.candidateName}
                                className="h-full w-full object-cover"
                                onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }}
                              />
                            ) : (
                              a.candidateName.charAt(0).toUpperCase()
                            )}
                          </div>
                          <div>
                            <button
                              onClick={() => setExamCandidateId(a.candidateId)}
                              className="font-bold text-slate-900 hover:text-indigo-600 hover:underline text-left cursor-pointer transition-colors"
                              title="Click to view candidate application dossier & enter marks"
                            >
                              {a.candidateName}
                            </button>
                            <div className="flex items-center gap-1.5 mt-0.5">
                              <span className="text-[10px] text-muted-foreground font-mono">{a.candidateCode}</span>
                              {a.specialityName && (
                                <Badge variant="outline" className="text-[9px] h-4 px-1.5 border-indigo-200 text-indigo-700 bg-indigo-50/50">
                                  {a.specialityName}
                                </Badge>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs">{a.candidateCode}</td>
                      <td className="px-4 py-3">
                        {a.mcqScore !== null && a.mcqScore !== undefined ? (
                          <Badge className="bg-sky-50 text-sky-800 border border-sky-200 text-[11px] font-black font-mono">
                            {a.mcqScore} / {a.mcqMax ?? getSpecialityRubric(a.specialityName ?? myStatus?.specialityName).mcqMax}
                          </Badge>
                        ) : (
                          <span className="text-xs text-muted-foreground font-mono">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-muted-foreground text-xs">
                        {a.scheduledAt ? new Date(a.scheduledAt).toLocaleString("en-IN") : "—"}
                      </td>
                      <td className="px-4 py-3">
                        {a.isAbsent ? (
                          <Badge className="bg-rose-100 text-rose-800 border-rose-300 text-[10px] font-black uppercase">
                            ABSENT
                          </Badge>
                        ) : a.existingScore ? (
                          <Badge className="bg-emerald-100 text-emerald-800 border-emerald-300 text-[10px] font-black font-mono">
                            Score: {a.existingScore.score} / {isMindMatterDoctor ? 10 : (a.vivaMax ?? getSpecialityRubric(a.specialityName ?? myStatus?.specialityName).vivaMax)}
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="text-[10px] bg-amber-50 text-amber-800 border-amber-300 font-bold">
                            Pending
                          </Badge>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="flex items-center justify-end gap-2">
                          <Button
                            size="sm"
                            disabled={Boolean(a.isAbsent)}
                            title={a.isAbsent ? "Candidate marked Absent by Super Admin" : "Open candidate evaluation"}
                            className={`font-bold text-xs gap-1.5 rounded-xl min-h-[44px] px-4 shadow-sm text-white ${
                              a.isAbsent
                                ? "bg-slate-300 text-slate-500 cursor-not-allowed"
                                : a.existingScore
                                ? "bg-indigo-600 hover:bg-indigo-700"
                                : "bg-orange-600 hover:bg-orange-700"
                            }`}
                            onClick={() => setExamCandidateId(a.candidateId)}
                          >
                            <Stethoscope className="h-3.5 w-3.5" />
                            {a.isAbsent ? "Absent" : a.existingScore ? "Review / Edit Score" : (isMindMatterDoctor ? "Score Mind Matter" : "Examine & Score")}
                          </Button>
                          {user?.role === "super_admin" && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={toggleAbsentMutation.isPending}
                              onClick={() => toggleAbsentMutation.mutate({ candidateId: a.candidateId, isAbsent: !a.isAbsent })}
                              className={`min-h-[44px] rounded-xl text-xs font-bold gap-1 ${
                                a.isAbsent
                                  ? "border-emerald-300 text-emerald-700 bg-emerald-50 hover:bg-emerald-100"
                                  : "border-rose-200 text-rose-700 bg-rose-50 hover:bg-rose-100"
                              }`}
                              title={a.isAbsent ? "Restore Present (Super Admin)" : "Mark Absent (Super Admin Only)"}
                            >
                              {a.isAbsent ? <UserCheck className="h-3.5 w-3.5" /> : <UserX className="h-3.5 w-3.5" />}
                              {a.isAbsent ? "Present" : "Absent"}
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* ─── Integrated Candidate Examination Dialog (Full View-Only Details + Marks Entry) ─── */}
      <CandidateExamDialog
        candidateId={examCandidateId}
        open={!!examCandidateId}
        onClose={() => setExamCandidateId(null)}
        stationName={myStatus?.panelName ?? null}
        roomNumber={myStatus?.roomNumber ?? null}
        panelSpecialityId={myStatus?.specialityId}
        panelSpecialityName={myStatus?.specialityName}
        isMindMatterPanel={isMindMatterDoctor}
        marksEntryEnabled={myStatus?.marksEntryEnabled !== false}
        isDoctorView={true}
        onSaved={() => {
          qc.invalidateQueries({ queryKey: ["doctor-assignments"] });
          qc.invalidateQueries({ queryKey: ["interview-scores"] });
          qc.invalidateQueries({ queryKey: ["panel-my-status"] });
        }}
      />

      {/* ─── Live Seat Matrix Modal ─── */}
      <SeatMatrixModal
        open={seatMatrixOpen}
        onClose={() => setSeatMatrixOpen(false)}
      />
      {myStatus?.marksEntryEnabled && (
        <Dialog open={!!scoreOpen} onOpenChange={(o) => { if (!o) { setScoreOpen(null); setScore(""); setRemarks(""); } }}>
          <DialogContent className="max-w-md rounded-3xl border-none shadow-2xl p-0 overflow-hidden bg-white">
            {(() => {
              const rubric = getSpecialityRubric(scoreOpen?.specialityName ?? myStatus?.specialityName);
              const maxVal = isMindMatterDoctor ? 10 : (scoreOpen?.vivaMax ?? rubric.vivaMax);
              const titleText = isMindMatterDoctor ? "Mind Matter Score" : "VIVA Score";
              const subText = isMindMatterDoctor ? "Maximum 10 marks · Mind Matter Panel" : `Maximum ${maxVal} marks · VIVA Panel`;
              const headerBg = isMindMatterDoctor ? "bg-amber-700" : "bg-indigo-700";
              const headerStarColor = isMindMatterDoctor ? "text-amber-300" : "text-indigo-300";
              const saveBtnBg = isMindMatterDoctor ? "bg-amber-700 hover:bg-amber-800" : "bg-indigo-700 hover:bg-indigo-800";
              const quickPresets = isMindMatterDoctor
                ? [6, 7, 8, 9, 10]
                : maxVal >= 75
                  ? [50, 55, 60, 68, 75]
                  : [35, 42, 48, 54, 60];
              
              return (
                <>
                  <DialogHeader className={`${headerBg} p-5 text-white`}>
                    <DialogTitle className="text-base font-black uppercase tracking-widest flex items-center gap-2">
                      <Star className={`h-4.5 w-4.5 ${headerStarColor}`} />
                      {titleText} — {scoreOpen?.candidateName}
                    </DialogTitle>
                    <p className="text-[11px] font-semibold mt-1">{subText}</p>
                  </DialogHeader>
                  <div className="p-6 space-y-5">
                    <div className="space-y-2.5">
                      <Label className="text-[10px] font-black uppercase text-slate-500 tracking-wider">Score (Max {maxVal})</Label>
                      <div className="flex items-center gap-1.5">
                        {[-1, -0.5].map((delta) => (
                          <Button
                            key={delta}
                            type="button"
                            variant="outline"
                            onClick={() => {
                              const cur = parseFloat(score);
                              const next = Math.max(0, Math.min(maxVal, Math.round(((Number.isFinite(cur) ? cur : 0) + delta) * 10) / 10));
                              setScore(Number.isInteger(next) ? String(next) : next.toFixed(1));
                            }}
                            className="min-h-[48px] min-w-[48px] px-2.5 rounded-xl font-black text-sm"
                          >
                            {delta}
                          </Button>
                        ))}
                        <Input
                          type="number"
                          inputMode="decimal"
                          min={0}
                          max={maxVal}
                          step="0.5"
                          value={score}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (v > maxVal) setScore(String(maxVal));
                            else if (v < 0) setScore("0");
                            else setScore(e.target.value);
                          }}
                          placeholder={`0–${maxVal}`}
                          className="h-14 border-2 rounded-xl font-black font-mono text-2xl text-center flex-1"
                        />
                        {[0.5, 1].map((delta) => (
                          <Button
                            key={delta}
                            type="button"
                            variant="outline"
                            onClick={() => {
                              const cur = parseFloat(score);
                              const next = Math.max(0, Math.min(maxVal, Math.round(((Number.isFinite(cur) ? cur : 0) + delta) * 10) / 10));
                              setScore(Number.isInteger(next) ? String(next) : next.toFixed(1));
                            }}
                            className="min-h-[48px] min-w-[48px] px-2.5 rounded-xl font-black text-sm"
                          >
                            +{delta}
                          </Button>
                        ))}
                      </div>
                      <div className="grid grid-cols-5 gap-1.5 pt-1">
                        {quickPresets.map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => setScore(String(preset))}
                            className={`min-h-[42px] rounded-xl font-mono text-xs font-black border transition-all ${
                              score === String(preset)
                                ? `${headerBg} text-white border-transparent`
                                : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                            }`}
                          >
                            {preset}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="space-y-2">
                      <Label className="text-[10px] font-black uppercase text-slate-500 tracking-wider">Remarks (Optional)</Label>
                      <textarea
                        value={remarks}
                        onChange={(e) => setRemarks(e.target.value)}
                        placeholder="Assessment notes..."
                        className="w-full min-h-[90px] p-3 text-sm font-semibold border-2 rounded-xl border-input bg-background"
                      />
                    </div>
                  </div>
                  <DialogFooter className="px-6 pb-6 gap-2">
                    <Button variant="outline" onClick={() => { setScoreOpen(null); setScore(""); setRemarks(""); }} className="rounded-xl flex-1 min-h-[48px]">
                      Cancel
                    </Button>
                    <Button
                      disabled={score === "" || submitScore.isPending}
                      onClick={() => scoreOpen && submitScore.mutate({ candidateId: scoreOpen.candidateId, score: Number(score), remarks })}
                      className={`rounded-xl flex-1 min-h-[48px] ${saveBtnBg} text-white font-black gap-1.5`}
                    >
                      {submitScore.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Star className="h-4 w-4" />}
                      Save Score
                    </Button>
                  </DialogFooter>
                </>
              );
            })()}
          </DialogContent>
        </Dialog>
      )}

      {/* Score entry removed for regular panel doctors. Candidate details shown in the Dossier modal below. */}

      {/* ─── Candidate Dossier Modal (Photo, Application Form, LORs, Mind Matter Score) ─── */}
      <Dialog open={!!dossierOpen} onOpenChange={(open) => { if (!open) { setDossierOpen(null); setScore(""); setRemarks(""); } }}>
        <DialogContent className="max-w-6xl w-[95vw] max-h-[90vh] p-0 rounded-[32px] overflow-hidden border border-slate-200 bg-white shadow-2xl flex flex-col">
          <DialogHeader className="bg-slate-900 text-white p-6 shrink-0 border-b border-white/5 flex flex-row items-center justify-between">
            <div>
              <DialogTitle className="text-xl font-black uppercase tracking-widest text-white flex items-center gap-2">
                <FileText className="h-5.5 w-5.5 text-orange-400" />
                Candidate Dossier — {dossierOpen?.candidateName}
              </DialogTitle>
              <div className="flex gap-2 mt-2">
                <Badge variant="outline" className="text-[10px] font-black uppercase text-orange-200 border-orange-500/30 bg-orange-500/10 h-6 px-3 border-none">
                  Code: {dossierOpen?.candidateCode}
                </Badge>
                {dossierOpen?.specialityName && (
                  <Badge variant="outline" className="text-[10px] font-black uppercase text-indigo-200 border-indigo-500/30 bg-indigo-500/10 h-6 px-3 border-none">
                    Panel: {dossierOpen.specialityName}
                  </Badge>
                )}
                {(candDetails?.mcqScore != null || dossierOpen?.mcqScore != null) && (
                  <Badge className="text-[10px] font-black font-mono text-sky-100 bg-sky-600/30 border border-sky-400/40 h-6 px-3">
                    MCQ: {dossierOpen?.mcqScore ?? candDetails?.mcqScore} / {dossierOpen?.mcqMax ?? getSpecialityRubric(dossierOpen?.specialityName ?? myStatus?.specialityName).mcqMax}
                  </Badge>
                )}
              </div>
            </div>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setDossierOpen(null)}
              className="text-white/60 hover:text-white hover:bg-white/10 rounded-full h-8 w-8"
            >
              <X className="h-4 w-4" />
            </Button>
          </DialogHeader>

          {dossierOpen && (
            <div className="flex-1 grid grid-cols-1 lg:grid-cols-3 gap-0 overflow-hidden min-h-[50vh]">
              {/* Left Column: Passport Photo, Profile Details, and LORs */}
              <div className="lg:col-span-1 border-r border-slate-200 bg-slate-50 flex flex-col p-6 space-y-6 overflow-y-auto fancy-scrollbar">
                
                {/* 1. Passport Photo Card */}
                <div className="flex flex-col items-center text-center space-y-3.5 bg-white p-6 rounded-3xl border border-slate-200 shadow-sm">
                  <div className="h-32 w-32 rounded-2xl bg-orange-50 border-2 border-orange-100 flex items-center justify-center font-black text-5xl text-orange-600 shadow-inner overflow-hidden relative">
                    {candLoading ? (
                      <Loader2 className="h-6 w-6 animate-spin text-orange-500" />
                    ) : (() => {
                      const token = localStorage.getItem("fellowship_token");
                      // Try direct photoUrl field first
                      if (candDetails?.photoUrl) {
                        const cleanPath = getCleanObjectPath(candDetails.photoUrl);
                        const src = cleanPath ? `/api/storage${cleanPath}?token=${token}` : candDetails.photoUrl;
                        return <img src={src} alt="Passport Photo" className="h-full w-full object-cover" onError={(e) => { (e.target as HTMLImageElement).style.display='none'; }} />;
                      }
                      // Fallback: search documents
                      const photoDoc = candDetails?.documents?.find((d: any) => 
                        d.docType?.toLowerCase().includes("photo") || 
                        d.docType?.toLowerCase().includes("profile") ||
                        d.docType?.toLowerCase().includes("picture")
                      );
                      if (photoDoc) {
                        const cleanPhotoPath = getCleanObjectPath(photoDoc.fileUrl);
                        const photoSrc = cleanPhotoPath
                          ? `/api/storage${cleanPhotoPath}?token=${token}`
                          : `/api/documents/${photoDoc.id}?token=${token}`;
                        return <img src={photoSrc} alt="Passport Photo" className="h-full w-full object-cover" onError={(e) => { (e.target as HTMLImageElement).style.display='none'; }} />;
                      }
                      return (dossierOpen?.candidateName ?? "?").charAt(0).toUpperCase();
                    })()}
                  </div>
                  <div>
                    <h3 className="text-lg font-black text-slate-900 leading-tight">{dossierOpen.candidateName}</h3>
                    <p className="text-xs font-mono font-bold text-slate-400 mt-1 uppercase">{dossierOpen.candidateCode}</p>
                  </div>
                </div>

                {/* 2. Personal Details Widget */}
                <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm space-y-4">
                  <h4 className="text-[10px] font-black text-slate-400 uppercase tracking-widest leading-none border-b pb-2">Academic Profile</h4>
                  {candLoading ? (
                    <div className="flex items-center justify-center py-4 text-slate-400 gap-1.5 font-bold text-xs">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-500" />
                      Loading profile...
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-3 text-left">
                      <div className="space-y-0.5">
                        <span className="text-[9px] font-bold text-slate-400 uppercase tracking-widest">Email Contact</span>
                        <p className="text-xs font-semibold text-slate-850 truncate">{candDetails?.email || "N/A"}</p>
                      </div>
                      <div className="space-y-0.5">
                        <span className="text-[9px] font-bold text-slate-400 uppercase tracking-widest">Phone Number</span>
                        <p className="text-xs font-semibold text-slate-850">{candDetails?.phone || "N/A"}</p>
                      </div>
                      <div className="space-y-0.5">
                        <span className="text-[9px] font-bold text-slate-400 uppercase tracking-widest">UG Degree</span>
                        <p className="text-xs font-semibold text-slate-850 truncate">{candDetails?.qualification || "N/A"}</p>
                      </div>
                      <div className="space-y-0.5">
                        <span className="text-[9px] font-bold text-slate-400 uppercase tracking-widest">PG Specialization</span>
                        <p className="text-xs font-semibold text-slate-850 truncate">{candDetails?.pgQualifications || "N/A"}</p>
                      </div>
                      <div className="space-y-0.5">
                        <span className="text-[9px] font-bold text-slate-400 uppercase tracking-widest">University</span>
                        <p className="text-xs font-semibold text-slate-850 truncate" title={candDetails?.collegeName}>{candDetails?.collegeName || "N/A"}</p>
                      </div>
                    </div>
                  )}
                </div>

                {/* 3. LOR 1 & LOR 2 File Access Card */}
                <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm space-y-4">
                  <h4 className="text-[10px] font-black text-slate-400 uppercase tracking-widest leading-none border-b pb-2 flex items-center gap-1.5">
                    <FileText className="h-3.5 w-3.5 text-indigo-500" />
                    Letters of Recommendation (LOR)
                  </h4>
                  {candLoading ? (
                    <div className="flex items-center justify-center py-4 text-slate-400 gap-1.5 font-bold text-xs">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-500" />
                      Loading LOR files...
                    </div>
                  ) : (() => {
                    const lors = candDetails?.documents?.filter((d: any) => 
                      d.docType?.toLowerCase().includes("lor") || 
                      d.fileName?.toLowerCase().includes("lor") || 
                      d.fileName?.toLowerCase().includes("recommendation")
                    ) || [];

                    if (lors.length === 0) {
                      return (
                        <div className="text-center py-4 text-slate-400 text-[11px] font-bold flex flex-col items-center justify-center gap-1 bg-slate-50 rounded-xl">
                          <AlertTriangle className="h-5 w-5 text-amber-500" />
                          No LOR files uploaded
                        </div>
                      );
                    }

                    return (
                      <div className="grid grid-cols-1 gap-2.5">
                        {lors.map((lor: any, idx: number) => (
                          <Button
                            key={lor.id}
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              const token = localStorage.getItem("fellowship_token");
                              // Always use authenticated API storage path
                              const cleanPath = getCleanObjectPath(lor.fileUrl);
                              const target = cleanPath
                                ? `/api/storage${cleanPath}?token=${token}`
                                : `/api/documents/${lor.id}?token=${token}`;
                              window.open(target, "_blank");
                            }}
                            className="h-10 text-[10px] font-black uppercase text-indigo-700 border-indigo-200 hover:bg-indigo-50 w-full flex items-center justify-center gap-2 rounded-xl shadow-xs"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            Open LOR {idx + 1}
                          </Button>
                        ))}
                      </div>
                    );
                  })()}
                </div>

                {/* 4. Score Entry — generalized for both VIVA and Mind Matter panel doctors */}
                {(() => {
                  const dossierRubric = getSpecialityRubric(dossierOpen?.specialityName ?? myStatus?.specialityName);
                  const maxVal = isMindMatterDoctor ? 10 : (dossierOpen?.vivaMax ?? dossierRubric.vivaMax);
                  const dossierPresets = isMindMatterDoctor
                    ? [6, 7, 8, 9, 10]
                    : maxVal >= 75
                      ? [50, 55, 60, 68, 75]
                      : [35, 42, 48, 54, 60];
                  const scoreLabel = isMindMatterDoctor ? "Mind Matter Score" : "VIVA Score";
                  const borderColor = isMindMatterDoctor ? "border-amber-300" : "border-emerald-300";
                  const bgColor = isMindMatterDoctor ? "bg-amber-50" : "bg-emerald-50";
                  const titleColor = isMindMatterDoctor ? "text-amber-700" : "text-emerald-700";
                  const chipBorder = isMindMatterDoctor ? "border-amber-200" : "border-emerald-200";
                  const scoreColor = isMindMatterDoctor ? "text-amber-700" : "text-emerald-700";
                  const inputBorder = isMindMatterDoctor ? "border-amber-300 focus-visible:ring-amber-400" : "border-emerald-300 focus-visible:ring-emerald-400";
                  const saveBtnBg = isMindMatterDoctor ? "bg-amber-700 hover:bg-amber-800" : "bg-emerald-700 hover:bg-emerald-800";
                  const remarksBorder = isMindMatterDoctor ? "border-amber-200 focus:border-amber-400" : "border-emerald-200 focus:border-emerald-400";
                  return (
                    <div className={`${bgColor} border-2 ${borderColor} p-5 rounded-3xl shadow-sm space-y-3`}>
                      <h4 className={`text-[10px] font-black ${titleColor} uppercase tracking-widest leading-none border-b ${chipBorder} pb-2 flex items-center gap-1.5`}>
                        <Star className="h-3.5 w-3.5" />
                        {scoreLabel} (Max {maxVal})
                      </h4>

                      {/* Current score chip */}
                      {dossierOpen?.existingScore && (
                        <div className={`flex items-center justify-between bg-white rounded-xl px-4 py-2 border ${chipBorder}`}>
                          <span className="text-xs font-bold text-slate-600">Current Score</span>
                          <span className={`text-2xl font-black ${scoreColor}`}>
                            {dossierOpen.existingScore.score}
                            <span className="text-sm font-bold text-slate-400">/{maxVal}</span>
                          </span>
                        </div>
                      )}

                      {myStatus?.marksEntryEnabled ? (
                        <>
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {[-1, -0.5].map((delta) => (
                              <Button
                                key={delta}
                                type="button"
                                variant="outline"
                                onClick={() => {
                                  const cur = parseFloat(score);
                                  const next = Math.max(0, Math.min(maxVal, Math.round(((Number.isFinite(cur) ? cur : 0) + delta) * 10) / 10));
                                  setScore(Number.isInteger(next) ? String(next) : next.toFixed(1));
                                }}
                                className="min-h-[48px] min-w-[46px] px-2 rounded-xl font-black text-xs bg-white"
                              >
                                {delta}
                              </Button>
                            ))}
                            <Input
                              type="number"
                              inputMode="decimal"
                              min={0}
                              max={maxVal}
                              step="0.5"
                              value={score}
                              onChange={(e) => {
                                const v = Number(e.target.value);
                                if (v > maxVal) setScore(String(maxVal));
                                else if (v < 0) setScore("0");
                                else setScore(e.target.value);
                              }}
                              placeholder={`0–${maxVal}`}
                              className={`h-14 border-2 ${inputBorder} rounded-xl font-black font-mono text-2xl text-center flex-1 min-w-[80px]`}
                            />
                            {[0.5, 1].map((delta) => (
                              <Button
                                key={delta}
                                type="button"
                                variant="outline"
                                onClick={() => {
                                  const cur = parseFloat(score);
                                  const next = Math.max(0, Math.min(maxVal, Math.round(((Number.isFinite(cur) ? cur : 0) + delta) * 10) / 10));
                                  setScore(Number.isInteger(next) ? String(next) : next.toFixed(1));
                                }}
                                className="min-h-[48px] min-w-[46px] px-2 rounded-xl font-black text-xs bg-white"
                              >
                                +{delta}
                              </Button>
                            ))}
                          </div>
                          <div className="grid grid-cols-5 gap-1.5">
                            {dossierPresets.map((preset) => (
                              <button
                                key={preset}
                                type="button"
                                onClick={() => setScore(String(preset))}
                                className={`min-h-[42px] rounded-xl font-mono text-xs font-black border transition-all ${
                                  score === String(preset)
                                    ? `${saveBtnBg} text-white border-transparent`
                                    : "bg-white text-slate-700 border-slate-200 hover:bg-slate-100"
                                }`}
                              >
                                {preset}
                              </button>
                            ))}
                          </div>
                          <Button
                            disabled={score === "" || submitScore.isPending}
                            onClick={() => dossierOpen && submitScore.mutate({ candidateId: dossierOpen.candidateId, score: Number(score), remarks })}
                            className={`w-full min-h-[48px] ${saveBtnBg} text-white font-black rounded-xl gap-1.5`}
                          >
                            {submitScore.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Star className="h-4 w-4" />}
                            Save Score
                          </Button>
                          <textarea
                            value={remarks}
                            onChange={(e) => setRemarks(e.target.value)}
                            placeholder="Remarks (optional)…"
                            rows={2}
                            className={`w-full p-2.5 text-xs font-semibold border-2 ${remarksBorder} rounded-xl bg-white resize-none focus:outline-none`}
                          />
                        </>
                      ) : (
                        !dossierOpen?.existingScore && (
                          <p className="text-xs font-bold text-slate-500 italic">No score entered yet — marks entry not enabled for your account on this panel.</p>
                        )
                      )}
                    </div>
                  );
                })()}

              </div>

              {/* Right Column: Printed Application Form Reader */}
              <div className="lg:col-span-2 bg-slate-100 flex flex-col h-full overflow-hidden">
                <div className="px-6 py-3 bg-white border-b border-slate-200 flex items-center justify-between shrink-0">
                  <span className="text-[10px] font-black uppercase text-slate-400 tracking-widest">Printed Application Form Viewer</span>
                  {dossierOpen.submissionId && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => window.open(`/api/submission-view/${dossierOpen.submissionId}?token=${localStorage.getItem("fellowship_token")}`, "_blank")}
                      className="h-8 text-[10px] font-extrabold uppercase text-indigo-600 hover:text-indigo-800 hover:bg-indigo-50 gap-1 rounded-lg"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Open Full Tab
                    </Button>
                  )}
                </div>
                <div className="flex-1 p-4 overflow-hidden relative bg-slate-200">
                  {dossierOpen.submissionId ? (
                    <iframe 
                      src={`/api/submission-view/${dossierOpen.submissionId}?token=${localStorage.getItem("fellowship_token")}`} 
                      className="w-full h-full border-none rounded-2xl shadow-inner bg-white absolute inset-0 p-4" 
                      title="Application Form Viewer"
                    />
                  ) : (
                    <div className="flex items-center justify-center h-full text-slate-450 text-xs font-bold bg-white/70 rounded-2xl m-4 border-2 border-dashed border-slate-200">
                      No application submission found for this candidate
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ─── Admin / CEC View ─── */
function AdminView({ toast, qc, isCEC }: { toast: ReturnType<typeof import("../hooks/use-toast").useToast>["toast"]; qc: ReturnType<typeof useQueryClient>; isCEC: boolean }) {
  const { activeProgram, activeProgramId } = useProgram();
  const [activeTab, setActiveTab] = useState<"panels" | "live" | "mcq" | "marks" | "scores" | "marksheet">("panels");
  const [assignDoctorId, setAssignDoctorId] = useState<number | null>(null);
  const [assignCandidateId, setAssignCandidateId] = useState("");
  const [assignScheduled, setAssignScheduled] = useState("");
  const [candidateSearch, setCandidateSearch] = useState("");

  // Dialogue state for score edits
  const [editingScoreEntry, setEditingScoreEntry] = useState<ScoreEntry | null>(null);
  const [editScoreValue, setEditScoreValue] = useState("");
  const [editScoreRemarks, setEditScoreRemarks] = useState("");

  const { data: livePanel = [], isLoading: liveLoading } = useQuery<PanelEntry[]>({
    queryKey: ["panel-live"],
    queryFn: () => api.get<PanelEntry[]>("/panel/live"),
    refetchInterval: 8000,
  });

  const { data: specialities = [] } = useQuery<{ id: number; name: string; code: string }[]>({
    queryKey: ["specialities", activeProgramId],
    queryFn: () => api.get(`/specialities${activeProgramId ? `?programId=${activeProgramId}` : ""}`),
  });

  const { data: doctors = [], isLoading: doctorsLoading } = useQuery<DoctorRow[]>({
    queryKey: ["doctor-assignments-admin"],
    queryFn: () => api.get<DoctorRow[]>("/interviews/doctor-assignments"),
    refetchInterval: 8000,
  });

  const { data: scores = [] } = useQuery<ScoreEntry[]>({
    queryKey: ["interview-scores"],
    queryFn: () => api.get<ScoreEntry[]>("/interviews/scores"),
    refetchInterval: 8000,
  });

  const { data: candidates = [] } = useQuery<Candidate[]>({
    queryKey: ["candidates", activeProgramId],
    queryFn: () => api.get<Candidate[]>(`/candidates${activeProgramId ? `?programId=${activeProgramId}` : ""}`),
    refetchInterval: 8000,
  });

  const { data: panels = [], isLoading: panelsLoading } = useQuery<Panel[]>({
    queryKey: ["panels", activeProgramId],
    queryFn: () => api.get<Panel[]>(`/panels${activeProgramId ? `?programId=${activeProgramId}` : ""}`),
    refetchInterval: 8000,
  });

  const assignMutation = useMutation({
    mutationFn: (body: { doctorId: number; candidateId: number; scheduledAt?: string }) =>
      api.post("/interviews/assign", body),
    onSuccess: () => {
      toast({ title: "Candidate assigned" });
      qc.invalidateQueries({ queryKey: ["doctor-assignments-admin"] });
      setAssignDoctorId(null); setAssignCandidateId(""); setAssignScheduled("");
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const removeMutation = useMutation({
    mutationFn: (id: number) => api.delete(`/interviews/assign/${id}`),
    onSuccess: () => { toast({ title: "Assignment removed" }); qc.invalidateQueries({ queryKey: ["doctor-assignments-admin"] }); },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const toggleDoctorStatusMutation = useMutation({
    mutationFn: ({ doctorId, isEngaged }: { doctorId: number; isEngaged: boolean }) =>
      api.patch(`/panel/status/${doctorId}`, { isEngaged }),
    onSuccess: () => {
      toast({ title: "Doctor status updated" });
      qc.invalidateQueries({ queryKey: ["panel-live"] });
      qc.invalidateQueries({ queryKey: ["panels"] });
      qc.invalidateQueries({ queryKey: ["display-live"] });
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const updateQueueStatusMutation = useMutation({
    mutationFn: ({ panelId, candidateId, status }: { panelId: number; candidateId: number; status: string }) =>
      api.patch(`/panels/${panelId}/queue/${candidateId}`, { status }),
    onSuccess: () => {
      toast({ title: "Queue status updated" });
      qc.invalidateQueries({ queryKey: ["panel-live"] });
      qc.invalidateQueries({ queryKey: ["panels"] });
      qc.invalidateQueries({ queryKey: ["display-live"] });
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const deleteScoreMutation = useMutation({
    mutationFn: (scoreId: number) =>
      api.delete(`/interviews/scores/${scoreId}`),
    onSuccess: () => {
      toast({ title: "Score deleted successfully" });
      qc.invalidateQueries({ queryKey: ["interview-scores"] });
      qc.invalidateQueries({ queryKey: ["candidates"] });
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const updateScoreMutation = useMutation({
    mutationFn: ({ scoreId, score, remarks }: { scoreId: number; score: number; remarks: string }) =>
      api.patch(`/interviews/scores/${scoreId}`, { score, remarks }),
    onSuccess: () => {
      toast({ title: "Score updated successfully" });
      qc.invalidateQueries({ queryKey: ["interview-scores"] });
      qc.invalidateQueries({ queryKey: ["candidates"] });
      setEditingScoreEntry(null);
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const handleCallNext = async (panelId: number) => {
    try {
      const queue = await api.get<QueueEntry[]>(`/panels/${panelId}/queue`);
      const nextCand = queue.find(q => q.status === "waiting");
      if (nextCand) {
        updateQueueStatusMutation.mutate({ panelId, candidateId: nextCand.candidateId, status: "in_progress" });
      } else {
        toast({ title: "Queue Empty", description: "No candidates waiting in this panel's queue." });
      }
    } catch (e: any) {
      toast({ title: "Error", description: e.message, variant: "destructive" });
    }
  };

  const filteredCandidates = candidates.filter((c) =>
    !candidateSearch || c.fullName.toLowerCase().includes(candidateSearch.toLowerCase()) || c.candidateCode.toLowerCase().includes(candidateSearch.toLowerCase())
  );

  const engagedCount = livePanel.filter((d) => d.isEngaged).length;
  const freeCount = livePanel.filter((d) => !d.isEngaged).length;
  const _ = isCEC; // suppress unused warning

  const tabs = [
    { key: "panels" as const, label: "Interview Stations", icon: LayoutGrid },
    { key: "live" as const, label: "Live Queue", icon: Activity },
    { key: "mcq" as const, label: "MCQ Marks Entry", icon: Sparkles },
    { key: "marks" as const, label: "Marks", icon: Award },
    { key: "marksheet" as const, label: "Mark Sheet", icon: FileText },
    { key: "scores" as const, label: `Scores (${scores.length})`, icon: Star },
  ];

  return (
    <div className="min-h-screen bg-[#fafafa] dark:bg-black p-4 md:p-8 space-y-8 animate-in fade-in duration-700">
      {/* Premium Header */}
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-orange-600 via-amber-600 to-orange-500 p-8 text-white shadow-2xl">
        <div className="absolute right-0 top-0 h-full w-1/3 bg-[radial-gradient(circle_at_center,_var(--tw-gradient-stops))] from-white/10 to-transparent blur-3xl" />
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-orange-100 text-sm font-medium">
              <Stethoscope className="h-4 w-4" />
              <span>Assessment Cycle</span>
            </div>
            <h1 className="text-4xl font-extrabold tracking-tight">Interviews & Stations</h1>
            <p className="text-orange-100/80 max-w-md">Orchestrate interview stations, enter written MCQ entrance marks, monitor live room queues, and review evaluations.</p>
          </div>
          <div className="flex flex-wrap gap-2 bg-black/10 p-1.5 rounded-2xl backdrop-blur-md">
            {tabs.map((t) => (
              <Button 
                key={t.key} 
                variant={activeTab === t.key ? "default" : "ghost"} 
                size="sm" 
                onClick={() => setActiveTab(t.key)}
                className={`h-10 px-4 rounded-xl font-bold uppercase text-[10px] tracking-widest transition-all border-none ${activeTab === t.key ? 'bg-white text-orange-600 shadow-lg' : 'text-orange-50 hover:bg-white/10 hover:text-white'}`}
              >
                <t.icon className="h-4 w-4 mr-2" />{t.label}
              </Button>
            ))}
          </div>
        </div>
      </div>

      {/* ── INTERVIEW PANELS / STATIONS ── */}
      {activeTab === "panels" && (
        <PanelsTab toast={toast} qc={qc} candidates={candidates} specialities={specialities} panels={panels} panelsLoading={panelsLoading} />
      )}

      {/* ── MCQ MARKS ENTRY ── */}
      {activeTab === "mcq" && (
        <McqMarksTab toast={toast} qc={qc} candidates={candidates} specialities={specialities} />
      )}

      {/* ── MARKS (SPECIALITY & SEPARATE COLUMNS) ── */}
      {activeTab === "marks" && (
        <MarksBreakdownTab toast={toast} candidates={candidates} specialities={specialities} scores={scores} panels={panels} />
      )}

      {/* ── LIVE STATUS ── */}
      {activeTab === "live" && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <Card className="border-green-200 bg-green-50 dark:bg-green-950/20 dark:border-green-800">
              <CardContent className="flex items-center gap-3 py-4">
                <div className="h-8 w-8 rounded-full bg-green-100 dark:bg-green-900 flex items-center justify-center"><div className="h-3 w-3 rounded-full bg-green-500" /></div>
                <div><p className="text-2xl font-bold text-green-700 dark:text-green-400">{freeCount}</p><p className="text-xs text-green-600 dark:text-green-500">Doctors Free</p></div>
              </CardContent>
            </Card>
            <Card className="border-red-200 bg-red-50 dark:bg-red-950/20 dark:border-red-800">
              <CardContent className="flex items-center gap-3 py-4">
                <div className="h-8 w-8 rounded-full bg-red-100 dark:bg-red-900 flex items-center justify-center"><div className="h-3 w-3 rounded-full animate-pulse bg-red-500" /></div>
                <div><p className="text-2xl font-bold text-red-700 dark:text-red-400">{engagedCount}</p><p className="text-xs text-red-600 dark:text-red-500">Interviews in Progress</p></div>
              </CardContent>
            </Card>
          </div>
          {liveLoading ? (
            <div className="text-center py-12 text-muted-foreground">Loading panel…</div>
          ) : livePanel.length === 0 ? (
            <div className="text-center py-16"><Activity className="h-12 w-12 mx-auto text-muted-foreground/40 mb-3" /><p className="text-muted-foreground">No panel doctors configured</p></div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {livePanel.map((d) => {
                const panel = panels.find(p => p.members.some(m => m.doctorId === d.doctorId));
                return (
                  <Card key={d.doctorId} className={`border-2 transition-all duration-500 ${d.isEngaged ? "border-red-300 bg-red-50/60 dark:bg-red-950/20 dark:border-red-700" : "border-green-300 bg-green-50/60 dark:bg-green-950/20 dark:border-green-700"}`}>
                    <CardContent className="p-4 space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="font-semibold text-sm">{d.doctorName}</p>
                          {d.unitName && <p className="text-[11px] text-muted-foreground">{d.unitName}</p>}
                          {panel && (
                            <p className="text-[10px] text-indigo-600 font-extrabold uppercase tracking-wider mt-0.5">
                              Panel: {panel.name} · Room {panel.roomNumber}
                            </p>
                          )}
                        </div>
                        <div className="shrink-0">
                          <Select 
                            value={d.isEngaged ? "engaged" : "free"} 
                            onValueChange={(val) => toggleDoctorStatusMutation.mutate({ doctorId: d.doctorId, isEngaged: val === "engaged" })}
                            disabled={toggleDoctorStatusMutation.isPending}
                          >
                            <SelectTrigger className={`h-8 w-28 text-xs font-bold rounded-full border-none transition-all shadow-sm flex items-center justify-between gap-2 px-3 py-1 cursor-pointer ${
                              d.isEngaged 
                                ? "bg-red-100 text-red-700 hover:bg-red-200 focus:ring-red-400" 
                                : "bg-green-100 text-green-700 hover:bg-green-200 focus:ring-green-400"
                            }`}>
                              <div className="flex items-center gap-1.5">
                                <div className={`h-1.5 w-1.5 rounded-full ${d.isEngaged ? "bg-red-500 animate-pulse" : "bg-green-500"}`} />
                                <span>{d.isEngaged ? "Engaged" : "Free"}</span>
                              </div>
                            </SelectTrigger>
                            <SelectContent className="rounded-xl">
                              <SelectItem value="free" className="text-xs font-semibold text-green-700 hover:bg-green-50 cursor-pointer">Free</SelectItem>
                              <SelectItem value="engaged" className="text-xs font-semibold text-red-700 hover:bg-red-50 cursor-pointer">Engaged</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                      {d.isEngaged && d.currentCandidateName && (
                        <div className="rounded-lg bg-background/70 border p-2.5 space-y-1">
                          <p className="text-[11px] text-muted-foreground font-medium uppercase tracking-wider">Current Candidate</p>
                          <p className="text-sm font-semibold">{d.currentCandidateName}</p>
                          {d.currentCandidateCode && <p className="text-xs font-mono text-muted-foreground">{d.currentCandidateCode}</p>}
                          {panel && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={updateQueueStatusMutation.isPending}
                              onClick={() => {
                                if (d.currentCandidateId) {
                                  updateQueueStatusMutation.mutate({ panelId: panel.id, candidateId: d.currentCandidateId, status: "done" });
                                }
                              }}
                              className="h-8 w-full mt-2 border-red-205 text-red-700 hover:bg-red-50 hover:border-red-300 font-bold rounded-xl text-xs uppercase"
                            >
                              Mark Candidate Done
                            </Button>
                          )}
                        </div>
                      )}
                      {!d.isEngaged && panel && (
                        <Button
                          size="sm"
                          disabled={updateQueueStatusMutation.isPending}
                          onClick={() => handleCallNext(panel.id)}
                          className="h-8 w-full bg-slate-900 hover:bg-indigo-750 text-white font-bold rounded-xl text-xs uppercase tracking-wider"
                        >
                          Call Next Candidate
                        </Button>
                      )}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
          <p className="text-center text-xs text-muted-foreground">Auto-refreshes every 4 seconds</p>
        </div>
      )}

      {/* ── MARK SHEET TAB ── */}
      {activeTab === "marksheet" && (
        <MarkSheetTab specialities={specialities} candidates={candidates} scores={scores} isCEC={isCEC} toast={toast} doctors={doctors} panels={panels} />
      )}

      {/* ── SCORES ── */}
      {activeTab === "scores" && (
        <Card>
          <CardHeader className="pb-0 pt-4 px-4">
            <CardTitle className="text-sm font-medium flex items-center gap-2">
              <Star className="h-4 w-4 text-yellow-500" /> Interview Results Breakdown
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0 mt-4">
            {scores.length === 0 ? (
              <div className="text-center py-16"><Star className="h-12 w-12 mx-auto text-muted-foreground/40 mb-3" /><p className="text-muted-foreground">No interview scores yet</p></div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b bg-muted/40">
                    <tr>
                      <th className="text-left px-4 py-3 font-medium text-muted-foreground">Candidate</th>
                      <th className="text-center px-4 py-3 font-medium text-muted-foreground">Avg. VIVA Score</th>
                      <th className="text-center px-4 py-3 font-medium text-muted-foreground">Avg. Mind Matter Score</th>
                      <th className="text-left px-4 py-3 font-medium text-muted-foreground">Doctor Breakdown</th>
                      <th className="text-right px-4 py-3 font-medium text-muted-foreground">Last Updated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(() => {
                      const grouped: Record<number, { name: string; code: string; scores: ScoreEntry[]; total: number }> = {};
                      scores.forEach((s) => {
                        if (!grouped[s.candidateId]) {
                          grouped[s.candidateId] = { name: s.candidateName, code: s.candidateCode, scores: [], total: s.totalMarks || 100 };
                        }
                        grouped[s.candidateId]!.scores.push(s);
                      });

                      const isMindMatterScore = (s: ScoreEntry) => {
                        return Boolean(s.isMindMatter) || s.specialityId === null || s.specialityId === undefined;
                      };

                      return Object.entries(grouped).map(([cid, data]) => {
                        const vivaScores = data.scores.filter(s => !isMindMatterScore(s));
                        const mmScores = data.scores.filter(s => isMindMatterScore(s));

                        const avgViva = vivaScores.length > 0
                          ? vivaScores.reduce((acc, s) => acc + s.score, 0) / vivaScores.length
                          : null;

                        const avgMM = mmScores.length > 0
                          ? mmScores.reduce((acc, s) => acc + s.score, 0) / mmScores.length
                          : null;

                        const lastDate = new Date(Math.max(...data.scores.map(s => new Date(s.submittedAt).getTime())));
                        
                        return (
                          <tr key={cid} className="border-b last:border-0 hover:bg-muted/20">
                            <td className="px-4 py-3">
                              <p className="font-semibold">{data.name}</p>
                              <p className="text-xs text-muted-foreground font-mono">{data.code}</p>
                            </td>
                            <td className="px-4 py-3 text-center">
                              <div className="flex flex-col items-center">
                                <span className="text-lg font-bold text-indigo-650">{avgViva !== null ? avgViva.toFixed(1) : "—"}</span>
                                <span className="text-[10px] text-muted-foreground">out of 50</span>
                              </div>
                            </td>
                            <td className="px-4 py-3 text-center">
                              <div className="flex flex-col items-center">
                                <span className="text-lg font-bold text-amber-600">{avgMM !== null ? avgMM.toFixed(1) : "—"}</span>
                                <span className="text-[10px] text-muted-foreground">out of 10</span>
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              <div className="space-y-1.5 max-w-[450px]">
                                {data.scores.map((s) => {
                                  const isMM = isMindMatterScore(s);
                                  return (
                                    <div key={s.id} className="flex items-center justify-between gap-3 bg-slate-50/50 hover:bg-slate-100/80 p-1.5 rounded-lg border border-slate-100">
                                      <div className="flex items-center gap-2">
                                        <Badge variant="outline" className={`h-5 px-1.5 font-mono text-[10px] bg-background font-bold ${isMM ? 'text-amber-700 border-amber-300 bg-amber-50' : 'text-indigo-700 border-indigo-300 bg-indigo-50'}`}>
                                          {s.score} / {isMM ? 10 : 50}
                                        </Badge>
                                        <span className="text-xs font-bold text-slate-700">{s.doctorName}</span>
                                        <span className="text-[9px] uppercase tracking-wider font-extrabold text-slate-500">
                                          ({isMM ? 'Mind Matter' : (s.specialityName ? `VIVA · ${s.specialityName}` : 'VIVA')})
                                        </span>
                                        {s.remarks && (
                                          <span className="text-[10px] italic text-muted-foreground truncate max-w-[120px]" title={s.remarks}>
                                            — "{s.remarks}"
                                          </span>
                                        )}
                                      </div>
                                      <div className="flex items-center gap-1.5 shrink-0">
                                        <button
                                          onClick={() => {
                                            setEditingScoreEntry(s);
                                            setEditScoreValue(String(s.score));
                                            setEditScoreRemarks(s.remarks || "");
                                          }}
                                          className="text-xs hover:scale-115 transition-transform"
                                          title="Edit score"
                                        >
                                          ✏️
                                        </button>
                                        <button
                                          onClick={() => {
                                            if (window.confirm(`Are you sure you want to delete the score entered by ${s.doctorName} for ${data.name}?`)) {
                                              deleteScoreMutation.mutate(s.id);
                                            }
                                          }}
                                          className="text-xs hover:scale-115 transition-transform"
                                          title="Delete score"
                                        >
                                          ❌
                                        </button>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </td>
                            <td className="px-4 py-3 text-right text-xs text-muted-foreground">
                              {fmtDate(lastDate)}
                              <br />
                              {fmtTime(lastDate)}
                            </td>
                          </tr>
                        );
                      });
                    })()}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Edit Score Entry Dialog */}
      <Dialog open={editingScoreEntry !== null} onOpenChange={(o) => { if (!o) setEditingScoreEntry(null); }}>
        <DialogContent className="max-w-sm rounded-2xl bg-white p-6 shadow-xl border">
          <DialogHeader><DialogTitle className="font-bold text-lg">Edit Score Entry</DialogTitle></DialogHeader>
          {editingScoreEntry && (
            <div className="space-y-4 pt-3">
              <div className="bg-slate-50 p-3.5 rounded-xl text-xs space-y-1 border">
                <p><strong>Candidate:</strong> {editingScoreEntry.candidateName} ({editingScoreEntry.candidateCode})</p>
                <p><strong>Doctor Name:</strong> {editingScoreEntry.doctorName}</p>
              </div>
              <div className="space-y-2">
                {(() => {
                  const isMM = editingScoreEntry.specialityId === null || editingScoreEntry.specialityId === undefined;
                  const maxVal = isMM ? 10 : 50;
                  return (
                    <>
                      <Label className="text-xs font-bold text-slate-700">Score Value (Max {maxVal})</Label>
                      <Input
                        type="number"
                        step="0.5"
                        min="0"
                        max={maxVal}
                        className="h-10 border-2 rounded-xl focus:ring-indigo-500 font-bold font-mono text-sm"
                        value={editScoreValue}
                        onChange={(e) => setEditScoreValue(e.target.value)}
                      />
                    </>
                  );
                })()}
              </div>
              <div className="space-y-2">
                <Label className="text-xs font-bold text-slate-700">Remarks</Label>
                <textarea
                  value={editScoreRemarks}
                  onChange={(e) => setEditScoreRemarks(e.target.value)}
                  className="w-full min-h-[85px] p-3 text-sm font-semibold border-2 rounded-xl focus:ring-indigo-500 focus:border-indigo-500 border-input bg-background"
                  placeholder="Consensus remarks..."
                />
              </div>
            </div>
          )}
          <DialogFooter className="pt-3 border-t">
            <Button variant="outline" className="rounded-xl h-10 text-xs font-bold" onClick={() => setEditingScoreEntry(null)}>Cancel</Button>
            <Button
              className="rounded-xl h-10 bg-slate-900 hover:bg-indigo-750 text-white font-bold text-xs uppercase"
              disabled={updateScoreMutation.isPending}
              onClick={() => {
                if (editingScoreEntry) {
                  const isMM = editingScoreEntry.specialityId === null || editingScoreEntry.specialityId === undefined;
                  const maxVal = isMM ? 10 : 50;
                  const val = parseFloat(editScoreValue);
                  if (isNaN(val) || val < 0 || val > maxVal) {
                    toast({ title: "Validation error", description: `Score must be between 0 and ${maxVal}`, variant: "destructive" });
                    return;
                  }
                  updateScoreMutation.mutate({
                    scoreId: editingScoreEntry.id,
                    score: val,
                    remarks: editScoreRemarks
                  });
                }
              }}
            >
              Save Changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Assign Dialog */}
      <Dialog open={assignDoctorId != null} onOpenChange={(o) => { if (!o) { setAssignDoctorId(null); setAssignCandidateId(""); setAssignScheduled(""); setCandidateSearch(""); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Assign Candidate to Doctor</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>Search Candidate</Label>
              <Input placeholder="Name or code…" value={candidateSearch} onChange={(e) => setCandidateSearch(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label>Select Candidate</Label>
              <Select value={assignCandidateId} onValueChange={setAssignCandidateId}>
                <SelectTrigger><SelectValue placeholder="Pick a candidate…" /></SelectTrigger>
                <SelectContent>
                  {filteredCandidates.map((c) => (
                    <SelectItem key={c.id} value={String(c.id)}>{c.fullName} · {c.candidateCode}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Scheduled Time (optional)</Label>
              <Input type="datetime-local" value={assignScheduled} onChange={(e) => setAssignScheduled(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setAssignDoctorId(null); setAssignCandidateId(""); }}>Cancel</Button>
            <Button disabled={!assignCandidateId || assignMutation.isPending}
              onClick={() => assignDoctorId && assignMutation.mutate({ doctorId: assignDoctorId, candidateId: Number(assignCandidateId), scheduledAt: assignScheduled || undefined })}>
              {assignMutation.isPending ? "Assigning…" : "Assign"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ─── Panels Tab ─── */
function PanelsTab({ toast, qc, candidates, specialities, panels, panelsLoading }: {
  toast: ReturnType<typeof import("../hooks/use-toast").useToast>["toast"];
  qc: ReturnType<typeof useQueryClient>;
  candidates: Candidate[];
  specialities: { id: number; name: string; code: string }[];
  panels: Panel[];
  panelsLoading: boolean;
}) {
  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createRoom, setCreateRoom] = useState("");
  const [createSpecialityId, setCreateSpecialityId] = useState<string>("none");
  const [createIsMindMatter, setCreateIsMindMatter] = useState(false);

  const [selectedPanelId, setSelectedPanelId] = useState<number | null>(null);
  const [addMemberDoctorId, setAddMemberDoctorId] = useState("");
  const [addCandidateId, setAddCandidateId] = useState("");
  const [candSearch, setCandSearch] = useState("");
  const [managePanel, setManagePanel] = useState<Panel | null>(null);

  const [editName, setEditName] = useState("");
  const [editRoom, setEditRoom] = useState("");
  const [editSpecialityId, setEditSpecialityId] = useState<string>("none");
  const [editIsMindMatter, setEditIsMindMatter] = useState(false);

  // Drag-and-drop state
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [dateFilter, setDateFilter] = useState<string>("all");

  const isLoading = panelsLoading;
  const filteredPanels = panels.filter((p) => dateFilter === "all" || p.examDate === dateFilter);


  const { data: doctorUsers = [] } = useQuery<DoctorUser[]>({
    queryKey: ["users"],
    queryFn: () => api.get<DoctorUser[]>("/users"),
    select: (u) => u.filter((x) => x.role === "doctor"),
  });

  const { data: panelQueue = [] } = useQuery<QueueEntry[]>({
    queryKey: ["panel-queue", selectedPanelId],
    queryFn: () => api.get<QueueEntry[]>(`/panels/${selectedPanelId}/queue`),
    enabled: selectedPanelId !== null,
    refetchInterval: 3000,
  });

  const createMutation = useMutation({
    mutationFn: (body: { name: string; roomNumber: string; specialityId?: number | null; isMindMatter?: boolean }) => api.post<Panel>("/panels", body),
    onSuccess: () => {
      toast({ title: "Panel created" });
      qc.invalidateQueries({ queryKey: ["panels"] });
      setCreateOpen(false); setCreateName(""); setCreateRoom(""); setCreateSpecialityId("none"); setCreateIsMindMatter(false);
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const deletePanelMutation = useMutation({
    mutationFn: (id: number) => api.delete(`/panels/${id}`),
    onSuccess: () => {
      toast({ title: "Panel deleted" });
      qc.invalidateQueries({ queryKey: ["panels"] });
      setSelectedPanelId(null);
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const updatePanelMutation = useMutation({
    mutationFn: ({ id, ...body }: { id: number; name?: string; roomNumber?: string; isActive?: boolean; specialityId?: number | null; isMindMatter?: boolean }) =>
      api.patch(`/panels/${id}`, body),
    onSuccess: () => {
      toast({ title: "Panel updated" });
      qc.invalidateQueries({ queryKey: ["panels"] });
      setManagePanel(null);
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  useEffect(() => {
    if (managePanel) {
      setEditName(managePanel.name);
      setEditRoom(managePanel.roomNumber);
      setEditSpecialityId(managePanel.specialityId ? String(managePanel.specialityId) : "none");
      setEditIsMindMatter((managePanel as any).isMindMatter ?? false);
    }
  }, [managePanel]);

  const addMemberMutation = useMutation({
    mutationFn: ({ panelId, doctorId }: { panelId: number; doctorId: number }) =>
      api.post(`/panels/${panelId}/members`, { doctorId }),
    onSuccess: () => {
      toast({ title: "Doctor added to panel" });
      qc.invalidateQueries({ queryKey: ["panels"] });
      setAddMemberDoctorId("");
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const setMainMemberMutation = useMutation({
    mutationFn: ({ panelId, doctorId, isMain, marksEntryEnabled }: { panelId: number; doctorId: number; isMain?: boolean; marksEntryEnabled?: boolean }) =>
      api.post(`/panels/${panelId}/members`, { doctorId, isMain, marksEntryEnabled }),
    onSuccess: () => {
      toast({ title: "Panel doctor settings updated" });
      qc.invalidateQueries({ queryKey: ["panels"] });
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const removeMemberMutation = useMutation({
    mutationFn: ({ panelId, doctorId }: { panelId: number; doctorId: number }) =>
      api.delete(`/panels/${panelId}/members/${doctorId}`),
    onSuccess: () => { toast({ title: "Doctor removed" }); qc.invalidateQueries({ queryKey: ["panels"] }); },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const addToQueueMutation = useMutation({
    mutationFn: ({ panelId, candidateId }: { panelId: number; candidateId: number }) =>
      api.post(`/panels/${panelId}/queue`, { candidateId }),
    onSuccess: () => {
      // Silently refresh queue — no toast needed
      qc.invalidateQueries({ queryKey: ["panel-queue", selectedPanelId] });
      setAddCandidateId(""); setCandSearch("");
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const updateQueueMutation = useMutation({
    mutationFn: ({ panelId, candidateId, status }: { panelId: number; candidateId: number; status: string }) =>
      api.patch(`/panels/${panelId}/queue/${candidateId}`, { status }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["panel-queue", selectedPanelId] });
      qc.invalidateQueries({ queryKey: ["display-live"] });
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const removeFromQueueMutation = useMutation({
    mutationFn: ({ panelId, candidateId }: { panelId: number; candidateId: number }) =>
      api.delete(`/panels/${panelId}/queue/${candidateId}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["panel-queue", selectedPanelId] }); },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const [reassignCandidate, setReassignCandidate] = useState<QueueEntry | null>(null);

  const reorderQueueMutation = useMutation({
    mutationFn: ({ panelId, candidateIds }: { panelId: number; candidateIds: number[] }) =>
      api.post(`/panels/${panelId}/queue/reorder`, { candidateIds }),
    onSuccess: () => {
      toast({ title: "Queue reordered" });
      qc.invalidateQueries({ queryKey: ["panel-queue", selectedPanelId] });
      qc.invalidateQueries({ queryKey: ["display-live"] });
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const priorityInsertMutation = useMutation({
    mutationFn: ({ panelId, candidateId, position }: { panelId: number; candidateId: number; position: number }) =>
      api.post(`/panels/${panelId}/queue/insert`, { candidateId, position }),
    onSuccess: () => {
      toast({ title: "Priority candidate inserted at top" });
      qc.invalidateQueries({ queryKey: ["panel-queue", selectedPanelId] });
      qc.invalidateQueries({ queryKey: ["display-live"] });
      setAddCandidateId(""); setCandSearch("");
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const reassignQueueMutation = useMutation({
    mutationFn: ({ panelId, candidateId, targetPanelId }: { panelId: number; candidateId: number; targetPanelId: number }) =>
      api.post(`/panels/${panelId}/queue/reassign`, { candidateId, targetPanelId }),
    onSuccess: () => {
      toast({ title: "Candidate reassigned successfully" });
      qc.invalidateQueries({ queryKey: ["panel-queue", selectedPanelId] });
      qc.invalidateQueries({ queryKey: ["panels"] });
      qc.invalidateQueries({ queryKey: ["display-live"] });
      setReassignCandidate(null);
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const autoAssignMutation = useMutation({
    mutationFn: (panelId: number) => api.post(`/panels/${panelId}/queue/auto-assign`, {}),
    onSuccess: (data: any) => {
      const added = (data as any)?.added ?? 0;
      toast({ title: "Auto-assign complete", description: `${added} candidate(s) added to queue.` });
      // Use refetchQueries to force a fresh fetch (bypasses 304 cache)
      qc.refetchQueries({ queryKey: ["panel-queue", selectedPanelId] });
      qc.invalidateQueries({ queryKey: ["display-live"] });
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const handleDrop = (fromIndex: number, toIndex: number) => {
    if (fromIndex === toIndex || !selectedPanel) return;
    const newQueue = [...waitingQueue];
    const [moved] = newQueue.splice(fromIndex, 1);
    newQueue.splice(toIndex, 0, moved!);

    const fullReorderedIds: number[] = [];
    if (currentCandidate) fullReorderedIds.push(currentCandidate.candidateId);
    newQueue.forEach(item => fullReorderedIds.push(item.candidateId));
    doneQueue.forEach(item => fullReorderedIds.push(item.candidateId));

    reorderQueueMutation.mutate({ panelId: selectedPanel.id, candidateIds: fullReorderedIds });
  };

  // Auto-select first panel
  useEffect(() => {
    if (panels.length > 0 && !selectedPanelId) {
      setSelectedPanelId(panels[0]!.id);
    }
  }, [panels, selectedPanelId]);

  const selectedPanel = panels.find((p) => p.id === selectedPanelId);

  // Compute eligible candidates for selected panel (matching speciality), sorted A-Z by full name
  const eligibleCandidates = (() => {
    if (!selectedPanel) return [];
    const specId = selectedPanel.specialityId ? Number(selectedPanel.specialityId) : null;
    let filtered = candidates.filter((c) => {
      if (!specId) return true; // General / Mind Matter panel: all candidates eligible
      const hasApp = (c as any).applications?.some((app: any) => Number(app.specialityId) === specId);
      const hasPref = (c as any).preferences?.some((p: any) => Number(p.specialityId) === specId);
      return hasApp || hasPref;
    });
    // Sort strictly A-Z by full name
    filtered = [...filtered].sort((a, b) =>
      (a.fullName ?? "").toLowerCase().localeCompare((b.fullName ?? "").toLowerCase())
    );
    return filtered;
  })();

  const filteredCandidates = eligibleCandidates.filter((c) =>
    !candSearch || c.fullName.toLowerCase().includes(candSearch.toLowerCase()) || c.candidateCode.toLowerCase().includes(candSearch.toLowerCase())
  );

  const currentCandidate = panelQueue.find((q) => q.status === "in_progress");
  const waitingQueue = panelQueue.filter((q) => q.status === "waiting");
  const doneQueue = panelQueue.filter((q) => q.status === "done");

  if (isLoading) return <div className="text-center py-12 text-muted-foreground">Loading panels…</div>;

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="text-sm text-muted-foreground">
          <span className="font-semibold text-foreground">{panels.length}</span> panels ·{" "}
          <span className="font-semibold text-emerald-600">{panels.filter((p) => p.isActive).length}</span> active
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" className="gap-1.5 border-amber-300 text-amber-700 hover:bg-amber-50 font-bold"
            onClick={() => { setCreateIsMindMatter(true); setCreateOpen(true); }}
          >
            <Plus className="h-4 w-4" /> Create Mind Matter Panel
          </Button>
          <Button size="sm" className="gap-1.5" onClick={() => { setCreateIsMindMatter(false); setCreateOpen(true); }}>
            <Plus className="h-4 w-4" /> Create Panel
          </Button>
        </div>
      </div>

      {panels.length === 0 ? (
        <div className="rounded-xl border border-dashed p-16 text-center space-y-3">
          <LayoutGrid className="h-12 w-12 mx-auto text-muted-foreground/40" />
          <p className="text-muted-foreground font-medium">No interview panels yet</p>
          <p className="text-xs text-muted-foreground">Create a panel to assign doctors and manage the interview queue</p>
          <Button onClick={() => setCreateOpen(true)} className="gap-1.5"><Plus className="h-4 w-4" /> Create First Panel</Button>
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-3">
          {/* Panel list */}
          <div className="space-y-2">
            <div className="flex items-center justify-between px-1">
              <p className="text-xs font-bold text-slate-700 uppercase tracking-wider">Stations / Panels</p>
              <span className="text-[10px] text-slate-500 font-semibold">{filteredPanels.length} total</span>
            </div>

            {/* Date filter toggle */}
            <div className="flex items-center gap-1.5 pb-1">
              <button
                type="button"
                onClick={() => setDateFilter("all")}
                className={`px-2 py-1 text-[11px] font-bold rounded-md transition-all ${
                  dateFilter === "all"
                    ? "bg-slate-900 text-white shadow-xs"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                All ({panels.length})
              </button>
              <button
                type="button"
                onClick={() => setDateFilter("07.12.2026")}
                className={`px-2 py-1 text-[11px] font-bold rounded-md transition-all ${
                  dateFilter === "07.12.2026"
                    ? "bg-indigo-600 text-white shadow-xs"
                    : "bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                }`}
              >
                07 Dec ({panels.filter((p) => p.examDate === "07.12.2026").length})
              </button>
              <button
                type="button"
                onClick={() => setDateFilter("08.12.2026")}
                className={`px-2 py-1 text-[11px] font-bold rounded-md transition-all ${
                  dateFilter === "08.12.2026"
                    ? "bg-indigo-600 text-white shadow-xs"
                    : "bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                }`}
              >
                08 Dec ({panels.filter((p) => p.examDate === "08.12.2026").length})
              </button>
            </div>

            {filteredPanels.map((p) => (
              <button
                key={p.id}
                onClick={() => setSelectedPanelId(p.id)}
                className={`w-full text-left rounded-xl border p-3 transition-all ${
                  selectedPanelId === p.id
                    ? "border-indigo-600 bg-indigo-50/40 ring-1 ring-indigo-500"
                    : "border-slate-200 hover:border-slate-300 bg-white"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <p className="font-bold text-sm text-slate-900 flex items-center gap-1.5">
                      {p.name}
                      {p.isMindMatter && (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[8px] font-black bg-amber-100 text-amber-800 border border-amber-200 uppercase tracking-wider">
                          MM
                        </span>
                      )}
                    </p>
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="text-xs text-slate-500 font-medium">Room: {p.roomNumber}</p>
                      {p.examDate && (
                        <span className="inline-flex items-center gap-1 text-[9px] font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 px-1.5 py-0.2 rounded">
                          <Calendar className="h-2.5 w-2.5 text-indigo-500" />
                          {p.examDate}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold ${p.isActive ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>
                      <span className={`h-1.5 w-1.5 rounded-full ${p.isActive ? "bg-emerald-500" : "bg-gray-400"}`} />
                      {p.isActive ? "Active" : "Inactive"}
                    </span>
                    <span className="text-[10px] text-slate-500 font-medium">1 tablet login</span>
                  </div>
                </div>
              </button>
            ))}
          </div>

          {/* Panel detail */}
          {selectedPanel && (
            <div className="lg:col-span-2 space-y-4">
              {/* Panel header */}
              <Card>
                <CardHeader className="pb-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <CardTitle className="flex items-center gap-2 text-base flex-wrap">
                        <DoorOpen className="h-4 w-4 text-orange-600" /> Room: {selectedPanel.roomNumber}
                        <span className="text-base font-bold text-slate-900">— {selectedPanel.name}</span>
                        {selectedPanel.examDate && (
                          <Badge variant="outline" className="border-indigo-200 text-indigo-700 bg-indigo-50 text-[10px] font-bold">
                            <Calendar className="h-3 w-3 mr-1 text-indigo-500" />
                            {selectedPanel.examDate}
                          </Badge>
                        )}
                        {selectedPanel.isMindMatter && (
                          <Badge className="bg-amber-100 text-amber-800 border-amber-200 font-bold uppercase tracking-wider text-[9px] hover:bg-amber-100">
                            Mind Matter Station
                          </Badge>
                        )}
                      </CardTitle>
                      {selectedPanel.specialityId && !selectedPanel.isMindMatter && (
                        <div className="mt-1">
                          <Badge variant="outline" className="text-[10px] text-primary border-primary/20 bg-primary/5">
                            Specialization: {specialities.find((s) => s.id === selectedPanel.specialityId)?.name || "Mapped"}
                          </Badge>
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Button size="sm" variant="outline" className="h-7 gap-1 text-xs"
                        onClick={() => updatePanelMutation.mutate({ id: selectedPanel.id, isActive: !selectedPanel.isActive })}>
                        {selectedPanel.isActive ? "Deactivate" : "Activate"}
                      </Button>
                      <Button size="sm" variant="ghost" className="h-7 w-7 p-0" onClick={() => setManagePanel(selectedPanel)}>
                        <Settings className="h-3.5 w-3.5" />
                      </Button>
                      <Button size="sm" variant="ghost" className="h-7 w-7 p-0 text-destructive hover:text-destructive hover:bg-destructive/10"
                        onClick={() => { if (window.confirm(`Delete panel "${selectedPanel.name}"?`)) deletePanelMutation.mutate(selectedPanel.id); }}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Panel Doctors</p>
                  {selectedPanel.members.length === 0 ? (
                    <p className="text-sm text-muted-foreground mb-3">No doctors assigned yet</p>
                  ) : (
                    <div className="border border-slate-200 rounded-xl overflow-hidden bg-slate-50/50 mb-3 shadow-sm">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="bg-slate-100/80 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider text-[9px]">
                            <th className="text-left px-3 py-2">Doctor Name</th>
                            <th className="text-center px-3 py-2 w-48">Marks Entry Enabled</th>
                            <th className="text-center px-3 py-2 w-16">Remove</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                          {selectedPanel.members.map((m) => (
                            <tr key={m.doctorId} className="hover:bg-slate-50/50 transition-colors">
                              <td className="px-3 py-2.5 font-semibold text-slate-755">
                                <div className="flex items-center gap-1.5">
                                  <UserCheck className={`h-3.5 w-3.5 ${m.marksEntryEnabled ? "text-emerald-500" : "text-slate-400"}`} />
                                  <span>{m.doctorName}</span>
                                </div>
                              </td>
                              <td className="px-3 py-2.5 text-center">
                                {/* Marks Entry Toggle */}
                                {!selectedPanel.isMindMatter ? (
                                  m.marksEntryEnabled ? (
                                    <button
                                      onClick={() => setMainMemberMutation.mutate({ panelId: selectedPanel.id, doctorId: m.doctorId, marksEntryEnabled: false, isMain: m.isMain })}
                                      className="text-[9px] h-5 px-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded transition-all font-bold inline-flex items-center justify-center gap-0.5 shadow-sm hover:scale-[1.02] active:scale-[0.98]"
                                      title="Click to Disable Marks Entry"
                                    >
                                      <span>Marks Entry ✓</span>
                                    </button>
                                  ) : (
                                    <button
                                      onClick={() => setMainMemberMutation.mutate({ panelId: selectedPanel.id, doctorId: m.doctorId, marksEntryEnabled: true, isMain: m.isMain })}
                                      className="text-[9px] h-5 px-2 bg-slate-200 hover:bg-emerald-100 hover:text-emerald-800 text-slate-650 rounded transition-all font-bold inline-flex items-center justify-center shadow-sm border border-slate-300/50 hover:scale-[1.02] active:scale-[0.98]"
                                      title="Enable Marks Entry"
                                    >
                                      Enable Marks
                                    </button>
                                  )
                                ) : (
                                  /* Mind Matter: Main Panelist Toggle */
                                  m.isMain ? (
                                    <button
                                      onClick={() => setMainMemberMutation.mutate({ panelId: selectedPanel.id, doctorId: m.doctorId, isMain: false, marksEntryEnabled: m.marksEntryEnabled })}
                                      className="text-[9px] h-5 px-2 bg-amber-500 hover:bg-amber-600 text-white rounded transition-all font-bold inline-flex items-center justify-center shadow-sm hover:scale-[1.02] active:scale-[0.98]"
                                      title="Click to Disable Main Doctor"
                                    >
                                      Main Doctor ✓
                                    </button>
                                  ) : (
                                    <button
                                      onClick={() => setMainMemberMutation.mutate({ panelId: selectedPanel.id, doctorId: m.doctorId, isMain: true, marksEntryEnabled: m.marksEntryEnabled })}
                                      className="text-[9px] h-5 px-2 bg-slate-200 hover:bg-amber-100 hover:text-amber-800 text-slate-650 rounded transition-all font-bold inline-flex items-center justify-center shadow-sm border border-slate-300/50 hover:scale-[1.02] active:scale-[0.98]"
                                      title="Make Main Doctor"
                                    >
                                      Make Main
                                    </button>
                                  )
                                )}
                              </td>
                              <td className="px-3 py-2.5 text-center">
                                <button className="text-slate-400 hover:text-red-500 hover:scale-110 transition-all duration-200 animate-in spin-in-12"
                                  onClick={() => removeMemberMutation.mutate({ panelId: selectedPanel.id, doctorId: m.doctorId })}>
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <div className="flex gap-2">
                    <Select value={addMemberDoctorId} onValueChange={setAddMemberDoctorId}>
                      <SelectTrigger className="h-8 text-xs flex-1">
                        <SelectValue placeholder="Add a doctor to this panel…" />
                      </SelectTrigger>
                      <SelectContent>
                        {doctorUsers
                          .filter((d) => !selectedPanel.members.find((m) => m.doctorId === d.id))
                          .map((d) => (
                            <SelectItem key={d.id} value={String(d.id)} className="text-xs">{d.fullName}</SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                    <Button size="sm" className="h-8 gap-1 text-xs" disabled={!addMemberDoctorId || addMemberMutation.isPending}
                      onClick={() => addMemberDoctorId && addMemberMutation.mutate({ panelId: selectedPanel.id, doctorId: Number(addMemberDoctorId) })}>
                      <UserPlus className="h-3.5 w-3.5" /> Add
                    </Button>
                  </div>
                </CardContent>
              </Card>

              {/* Queue */}
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center justify-between">
                    <span className="flex items-center gap-2"><Users className="h-4 w-4" /> Interview Queue</span>
                    <div className="flex items-center gap-2">
                      <Badge variant="secondary" className="text-xs">
                        {waitingQueue.length} waiting · {doneQueue.length} done
                      </Badge>
                      {selectedPanel.specialityId && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-[10px] gap-1 font-bold uppercase tracking-wider border-indigo-200 text-indigo-700 hover:bg-indigo-50"
                          disabled={autoAssignMutation.isPending}
                          onClick={() => selectedPanelId && autoAssignMutation.mutate(selectedPanelId)}
                          title="Auto-add all matching candidates (A-Z) to queue"
                        >
                          {autoAssignMutation.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <UserPlus className="h-3 w-3" />}
                          Auto-assign All
                        </Button>
                      )}
                    </div>
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {/* Currently in session */}
                  {currentCandidate ? (
                    <div className="rounded-lg border-2 border-orange-400 bg-orange-50 dark:bg-orange-950/30 p-3">
                      <p className="text-[10px] font-semibold text-orange-500 uppercase tracking-wider mb-1">In Session</p>
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="font-semibold">{currentCandidate.candidateName}</p>
                          <p className="text-xs font-mono text-muted-foreground">{currentCandidate.candidateCode}</p>
                          {currentCandidate.calledAt && (
                            <p className="text-[10px] text-muted-foreground mt-0.5">
                              Since {fmtTime(currentCandidate.calledAt)}
                            </p>
                          )}
                        </div>
                        <Button size="sm" variant="outline" className="h-7 gap-1 text-xs border-orange-300 text-orange-700 hover:bg-orange-50"
                          onClick={() => updateQueueMutation.mutate({ panelId: selectedPanel.id, candidateId: currentCandidate.candidateId, status: "done" })}>
                          <CheckCircle2 className="h-3 w-3" /> Done
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-lg border border-dashed p-3 text-center text-sm text-muted-foreground">
                      No active interview — call the next candidate below
                    </div>
                  )}

                  {/* Waiting list — draggable */}
                  {waitingQueue.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Waiting Queue</p>
                        <p className="text-[9px] text-muted-foreground/60 font-medium flex items-center gap-1">
                          <GripVertical className="h-3 w-3" /> Drag to reorder
                        </p>
                      </div>
                      {waitingQueue.map((q, i) => (
                        <div
                          key={q.id}
                          draggable
                          onDragStart={() => { setDragIndex(i); setDragOverIndex(null); }}
                          onDragEnd={() => { setDragIndex(null); setDragOverIndex(null); }}
                          onDragOver={(e) => { e.preventDefault(); setDragOverIndex(i); }}
                          onDrop={(e) => {
                            e.preventDefault();
                            if (dragIndex !== null) handleDrop(dragIndex, i);
                            setDragIndex(null); setDragOverIndex(null);
                          }}
                          className={`flex items-center justify-between rounded-xl border px-3 py-2.5 transition-all duration-150 cursor-grab active:cursor-grabbing select-none
                            ${
                              dragIndex === i
                                ? "opacity-40 border-dashed border-orange-300 bg-orange-50/30 scale-[0.98]"
                                : dragOverIndex === i
                                ? "border-indigo-400 bg-indigo-50/60 shadow-md shadow-indigo-100 scale-[1.01]"
                                : "border bg-muted/30 hover:bg-muted/50"
                            }`
                          }
                        >
                          <div className="flex items-center gap-2.5">
                            <GripVertical className="h-4 w-4 text-muted-foreground/40 flex-shrink-0" />
                            <span className="text-xs font-bold text-muted-foreground w-5 text-center">{i + 1}</span>
                            <div>
                              <p className="text-sm font-semibold">{q.candidateName}</p>
                              <p className="text-xs font-mono text-muted-foreground">{q.candidateCode}</p>
                            </div>
                          </div>
                          <div className="flex items-center gap-1">
                            {i === 0 && !currentCandidate && (
                              <Button size="sm" className="h-7 gap-1 text-xs px-2"
                                onClick={() => updateQueueMutation.mutate({ panelId: selectedPanel.id, candidateId: q.candidateId, status: "in_progress" })}>
                                <ArrowRight className="h-3 w-3" /> Call
                              </Button>
                            )}
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7 p-0 text-muted-foreground hover:text-orange-600 hover:bg-orange-50"
                              onClick={() => setReassignCandidate(q)}
                              title="Reassign to another panel"
                            >
                              <ExternalLink className="h-4 w-4" />
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                              onClick={() => {
                                if (window.confirm(`Remove ${q.candidateName} from the queue?`)) {
                                  removeFromQueueMutation.mutate({ panelId: selectedPanel.id, candidateId: q.candidateId });
                                }
                              }}
                              title="Remove"
                            >
                              <X className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Add to queue */}
                  <div className="pt-2 border-t space-y-2">
                    <p className="text-xs text-muted-foreground font-medium">Add candidate to queue</p>
                    <Input
                      placeholder="Search candidate by name or code…" value={candSearch}
                      onChange={(e) => setCandSearch(e.target.value)}
                      className="h-8 text-xs"
                    />
                    <div className="flex gap-2">
                      <Select value={addCandidateId} onValueChange={setAddCandidateId}>
                        <SelectTrigger className="h-8 text-xs flex-1"><SelectValue placeholder="Select candidate…" /></SelectTrigger>
                        <SelectContent>
                          {filteredCandidates
                            .filter((c) => !panelQueue.find((q) => q.candidateId === c.id && q.status !== "done"))
                            .filter((c) => {
                              if (!selectedPanel?.specialityId) return true; // General panel accepts any candidate
                              const specId = Number(selectedPanel.specialityId);
                              const hasApp = (c as any).applications?.some((app: any) => Number(app.specialityId) === specId);
                              const hasPref = (c as any).preferences?.some((p: any) => Number(p.specialityId) === specId);
                              return hasApp || hasPref;
                            })
                            .map((c) => (
                              <SelectItem key={c.id} value={String(c.id)} className="text-xs">{c.fullName} · {c.candidateCode}</SelectItem>
                            ))}
                        </SelectContent>
                      </Select>
                      <Button size="sm" className="h-8 text-xs gap-1" disabled={!addCandidateId || addToQueueMutation.isPending}
                        onClick={() => addCandidateId && addToQueueMutation.mutate({ panelId: selectedPanel.id, candidateId: Number(addCandidateId) })}>
                        <Plus className="h-3.5 w-3.5" /> Add
                      </Button>
                      <Button size="sm" variant="destructive" className="h-8 text-xs gap-1 bg-red-650 hover:bg-red-705 text-white font-bold" disabled={!addCandidateId || priorityInsertMutation.isPending}
                        onClick={() => addCandidateId && priorityInsertMutation.mutate({ panelId: selectedPanel.id, candidateId: Number(addCandidateId), position: 0 })}>
                        <ShieldAlert className="h-3.5 w-3.5 text-white animate-pulse" /> Priority Insert
                      </Button>
                    </div>
                  </div>

                  {/* Done */}
                  {doneQueue.length > 0 && (
                    <div className="pt-1">
                      <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">Completed Today ({doneQueue.length})</p>
                      <div className="flex flex-wrap gap-1.5">
                        {doneQueue.map((q) => (
                          <span key={q.id} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 text-xs">
                            <CheckCircle2 className="h-2.5 w-2.5" /> {q.candidateCode}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {waitingQueue.length === 0 && !currentCandidate && doneQueue.length === 0 && (
                    <div className="text-center py-4 text-sm text-muted-foreground flex items-center justify-center gap-2">
                      <Clock className="h-4 w-4" /> Queue is empty — add candidates above
                    </div>
                  )}

                  {/* Eligible Candidates List (sorted A-Z) */}
                  {eligibleCandidates.length > 0 && (
                    <div className="pt-3 border-t space-y-2">
                      <div className="flex items-center justify-between">
                        <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">
                          {selectedPanel?.isMindMatter ? "Mind Matter — All Eligible Students (A-Z)" : "All Eligible Students (A-Z)"}
                          <span className="ml-1.5 text-primary font-bold">({eligibleCandidates.length})</span>
                        </p>
                        {(selectedPanel?.specialityId || selectedPanel?.isMindMatter) && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-6 text-[9px] font-bold uppercase tracking-wider text-indigo-600 hover:bg-indigo-50 px-2"
                            disabled={autoAssignMutation.isPending}
                            onClick={() => selectedPanelId && autoAssignMutation.mutate(selectedPanelId)}
                          >
                            Add All to Queue
                          </Button>
                        )}
                      </div>
                      <div className="max-h-56 overflow-y-auto fancy-scrollbar space-y-1 rounded-lg border bg-muted/20 p-2">
                        {eligibleCandidates.map((c, idx) => {
                          const inQueue = panelQueue.some(q => q.candidateId === c.id && q.status !== "done");
                          const isDone = panelQueue.some(q => q.candidateId === c.id && q.status === "done");
                          return (
                            <div key={c.id} className={`flex items-center justify-between px-2 py-1.5 rounded-lg text-xs transition-colors ${
                              isDone ? "bg-emerald-50 border border-emerald-100" :
                              inQueue ? "bg-indigo-50 border border-indigo-100" :
                              "bg-background border border-border hover:bg-muted/40"
                            }`}>
                              <div className="flex items-center gap-2">
                                <span className="w-5 text-center font-mono text-[10px] text-muted-foreground">{idx + 1}</span>
                                <div>
                                  <p className="font-semibold text-xs">{c.fullName}</p>
                                  <p className="font-mono text-[10px] text-muted-foreground">{c.candidateCode}</p>
                                </div>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                {isDone && <Badge className="text-[9px] h-4 px-1.5 bg-emerald-100 text-emerald-700 border-emerald-200">Done</Badge>}
                                {inQueue && !isDone && <Badge className="text-[9px] h-4 px-1.5 bg-indigo-100 text-indigo-700 border-indigo-200">In Queue</Badge>}
                                {!inQueue && !isDone && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    className="h-6 px-2 text-[9px] font-bold uppercase text-primary hover:bg-primary/10"
                                    disabled={addToQueueMutation.isPending}
                                    onClick={() => addToQueueMutation.mutate({ panelId: selectedPanel!.id, candidateId: c.id })}
                                  >
                                    + Add
                                  </Button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          )}
        </div>
      )}

      {/* Create Panel Dialog */}
      <Dialog open={createOpen} onOpenChange={(o) => { if (!o) { setCreateOpen(false); setCreateName(""); setCreateRoom(""); setCreateSpecialityId("none"); setCreateIsMindMatter(false); } }}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Create Interview Panel</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>Panel Name</Label>
              <Input placeholder="e.g. Panel A, VR Panel…" value={createName} onChange={(e) => setCreateName(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label>Room Number / Name</Label>
              <Input placeholder="e.g. Room 101, Conference Hall…" value={createRoom} onChange={(e) => setCreateRoom(e.target.value)} />
            </div>
            {/* Hide specialization for Mind Matter panels — they cover ALL candidates */}
            {!createIsMindMatter && (
              <div className="space-y-1.5">
                <Label>Specialization Mapping</Label>
                <Select value={createSpecialityId} onValueChange={setCreateSpecialityId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select Specialization..." />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">None (General Panel)</SelectItem>
                    {specialities.filter((s, idx, arr) => arr.findIndex(x => x.name.toLowerCase() === s.name.toLowerCase()) === idx).map((s) => (
                      <SelectItem key={s.id} value={String(s.id)}>{s.name} ({s.code})</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {!createIsMindMatter && (
              <div className="flex items-center gap-2 pt-1">
                <input
                  type="checkbox"
                  id="createIsMindMatter"
                  checked={createIsMindMatter}
                  onChange={(e) => { setCreateIsMindMatter(e.target.checked); if (e.target.checked) setCreateSpecialityId("none"); }}
                  className="h-4 w-4 rounded border-gray-350 text-orange-650 focus:ring-orange-500 cursor-pointer"
                />
                <Label htmlFor="createIsMindMatter" className="text-xs font-bold text-slate-750 cursor-pointer select-none">Is Mind Matter Panel</Label>
              </div>
            )}
            {createIsMindMatter && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs font-semibold text-amber-800 leading-relaxed">
                ✅ <strong>Auto-allocation:</strong> All registered candidates will be automatically assigned to this Mind Matter panel when it is created. No manual assignment needed.
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button disabled={!createName.trim() || !createRoom.trim() || createMutation.isPending}
              onClick={() => createMutation.mutate({
                name: createName.trim(),
                roomNumber: createRoom.trim(),
                specialityId: createSpecialityId === "none" ? null : Number(createSpecialityId),
                isMindMatter: createIsMindMatter
              })}>
              {createMutation.isPending ? "Creating…" : "Create Panel"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Panel Info / Manage Dialog */}
      <Dialog open={managePanel !== null} onOpenChange={(o) => { if (!o) setManagePanel(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Manage Panel — {managePanel?.name}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>Panel Name</Label>
              <Input value={editName} onChange={(e) => setEditName(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label>Room Number / Name</Label>
              <Input value={editRoom} onChange={(e) => setEditRoom(e.target.value)} />
            </div>
            {!editIsMindMatter && (
              <div className="space-y-1.5">
                <Label>Specialization Mapping</Label>
                <Select value={editSpecialityId} onValueChange={setEditSpecialityId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select Specialization..." />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">None (General Panel)</SelectItem>
                    {specialities.filter((s, idx, arr) => arr.findIndex(x => x.name.toLowerCase() === s.name.toLowerCase()) === idx).map((s) => (
                      <SelectItem key={s.id} value={String(s.id)}>{s.name} ({s.code})</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {!managePanel?.isMindMatter && (
              <div className="flex items-center gap-2 pt-1">
                <input 
                  type="checkbox" 
                  id="editIsMindMatter"
                  checked={editIsMindMatter} 
                  onChange={(e) => {
                    setEditIsMindMatter(e.target.checked);
                    if (e.target.checked) {
                      setEditSpecialityId("none");
                    }
                  }}
                  className="h-4 w-4 rounded border-gray-350 text-orange-650 focus:ring-orange-500 cursor-pointer"
                />
                <Label htmlFor="editIsMindMatter" className="text-xs font-bold text-slate-755 cursor-pointer select-none">Is Mind Matter Panel</Label>
              </div>
            )}
            <div className="flex justify-between border-t pt-2 text-sm">
              <span className="text-muted-foreground">Members count:</span>
              <span className="font-semibold">{managePanel?.members.length} doctors</span>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setManagePanel(null)}>Cancel</Button>
            <Button disabled={!editName.trim() || !editRoom.trim() || updatePanelMutation.isPending}
              onClick={() => managePanel && updatePanelMutation.mutate({
                id: managePanel.id,
                name: editName.trim(),
                roomNumber: editRoom.trim(),
                specialityId: editSpecialityId === "none" ? null : Number(editSpecialityId),
                isMindMatter: editIsMindMatter
              })}>
              {updatePanelMutation.isPending ? "Saving…" : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reassign Candidate Dialog */}
      <Dialog open={reassignCandidate !== null} onOpenChange={(o) => { if (!o) setReassignCandidate(null); }}>
        <DialogContent className="max-w-sm rounded-2xl bg-white p-6 shadow-xl border border-slate-100">
          <DialogHeader className="pb-3 border-b">
            <DialogTitle className="flex items-center gap-2 text-slate-800 font-black uppercase tracking-wider text-sm">
              <ExternalLink className="h-5 w-5 text-indigo-500 animate-pulse" />
              Reassign Candidate
            </DialogTitle>
          </DialogHeader>
          {reassignCandidate && (
            <div className="space-y-4 py-4">
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-100 text-xs">
                <p className="text-[10px] uppercase font-black text-slate-400 tracking-wider">Candidate to Reassign</p>
                <p className="font-bold text-sm text-slate-800 mt-1">{reassignCandidate.candidateName}</p>
                <p className="font-mono text-[10px] text-slate-500 mt-0.5">{reassignCandidate.candidateCode}</p>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-bold text-slate-700">Target Interview Panel</Label>
                <Select
                  onValueChange={(val) => {
                    if (val && selectedPanel) {
                      reassignQueueMutation.mutate({
                        panelId: selectedPanel.id,
                        candidateId: reassignCandidate.candidateId,
                        targetPanelId: Number(val)
                      });
                    }
                  }}
                >
                  <SelectTrigger className="h-10 text-xs rounded-xl">
                    <SelectValue placeholder="Choose target panel..." />
                  </SelectTrigger>
                  <SelectContent className="rounded-xl">
                    {panels
                      .filter((p) => p.id !== selectedPanel?.id)
                      .map((p) => (
                        <SelectItem key={p.id} value={String(p.id)} className="text-xs">
                          {p.name} (Room {p.roomNumber})
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}
          <DialogFooter className="pt-3 border-t">
            <Button variant="outline" className="rounded-xl h-10 text-xs font-bold" onClick={() => setReassignCandidate(null)}>Cancel</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
function EditableCell({ 
  value, 
  onSave, 
  max, 
  canEdit 
}: { 
  value: number | null; 
  onSave: (val: number | null) => Promise<void>; 
  max: number; 
  canEdit: boolean; 
}) {
  const { toast } = useToast();
  const [isEditing, setIsEditing] = useState(false);
  const [tempValue, setTempValue] = useState<string>(value !== null ? String(value) : "");
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setTempValue(value !== null ? String(value) : "");
  }, [value]);

  if (!canEdit) {
    return <span className="tabular-nums font-mono text-sm text-slate-650">{value !== null ? value.toFixed(1) : "—"}</span>;
  }

  const handleBlurOrEnter = async () => {
    if (isSaving) return;
    
    const trimmed = tempValue.trim();
    if (trimmed === "") {
      setIsEditing(false);
      if (value !== null) {
        setIsSaving(true);
        try {
          await onSave(null);
        } catch {}
        setIsSaving(false);
      }
      return;
    }

    const num = parseFloat(trimmed);
    if (isNaN(num) || num < 0 || num > max) {
      toast({
        title: "Validation warning",
        description: `Score must be a valid number between 0 and ${max}.`,
        variant: "destructive"
      });
      setTempValue(value !== null ? String(value) : "");
      setIsEditing(false);
      return;
    }

    setIsEditing(false);
    if (num !== value) {
      setIsSaving(true);
      try {
        await onSave(num);
      } catch {}
      setIsSaving(false);
    }
  };

  if (isEditing) {
    return (
      <div className="relative flex items-center justify-end">
        <Input
          type="number"
          step="0.5"
          min="0"
          max={max}
          className="w-28 h-10 text-base text-right font-mono font-black border-2 border-orange-500 focus:ring-orange-500 rounded-xl pr-9 pl-2 bg-orange-50/30 animate-in zoom-in-95 duration-150"
          value={tempValue}
          onChange={(e) => setTempValue(e.target.value)}
          onBlur={handleBlurOrEnter}
          onKeyDown={(e) => {
            if (e.key === "Enter") handleBlurOrEnter();
            if (e.key === "Escape") {
              setIsEditing(false);
              setTempValue(value !== null ? String(value) : "");
            }
          }}
          autoFocus
        />
        <span className="absolute right-2 text-[10px] font-black text-orange-600/60 pointer-events-none select-none">/{max}</span>
      </div>
    );
  }

  return (
    <div 
      onClick={() => setIsEditing(true)} 
      className="inline-flex items-center justify-end gap-2 cursor-pointer hover:bg-orange-50/70 hover:text-orange-750 px-3.5 py-2 rounded-xl border border-dashed border-slate-200 hover:border-orange-300 transition-all font-mono text-slate-900 font-black text-sm"
      title="Click to edit score"
    >
      {isSaving ? (
        <span className="text-xs text-orange-600 animate-pulse font-sans font-bold">Saving...</span>
      ) : (
        <span className="tabular-nums">{value !== null ? value.toFixed(1) : "—"}</span>
      )}
      <span className="text-xs text-slate-400 select-none opacity-50 hover:opacity-100 transition-opacity">✏️</span>
    </div>
  );
}

/* ─── Premium Mark Sheet Tab Component ─── */
function MarkSheetTab({ specialities, candidates, scores, isCEC, toast, doctors, panels = [] }: {
  specialities: { id: number; name: string; code: string }[];
  candidates: any[];
  scores: any[];
  isCEC: boolean;
  toast: any;
  doctors: any[];
  panels?: Panel[];
}) {
  const [selectedSpec, setSelectedSpec] = useState<string>("all");
  const [searchTerm, setSearchTerm] = useState("");
  const [vivaDialogOpen, setVivaDialogOpen] = useState<{ candidate: any; specialityId?: number } | null>(null);
  const { user } = useAuth();
  const qc = useQueryClient();

  const canEdit = user?.role === "central_exam_coordinator" || user?.role === "super_admin" || user?.role === "program_admin";

  const updateScoreMutation = useMutation({
    mutationFn: ({ 
      candidateId, 
      mcqScore,
      commonScore,
      specialityPartScore,
      psychometricScore, 
      vivaScore,
      targetDoctorId,
      specialityId,
    }: { 
      candidateId: number; 
      mcqScore?: number | null;
      commonScore?: number | null;
      specialityPartScore?: number | null;
      psychometricScore?: number | null; 
      vivaScore?: number | null; 
      targetDoctorId?: number | null;
      specialityId?: number | null;
    }) => {
      const specId = specialityId !== undefined
        ? specialityId
        : (selectedSpec !== "all" ? Number(selectedSpec) : null);
      return api.patch(`/candidates/${candidateId}/marks`, {
        mcqScore,
        commonScore,
        specialityPartScore,
        psychometricScore,
        vivaScore,
        specialityId: specId,
        targetDoctorId
      });
    },
    onSuccess: () => {
      toast({ title: "Score updated successfully" });
      qc.invalidateQueries({ queryKey: ["candidates"] });
      qc.invalidateQueries({ queryKey: ["interview-scores"] });
      qc.invalidateQueries({ queryKey: ["rankings"] });
    },
    onError: (e: any) => {
      let desc = e.message;
      if (e.response?.status === 403) {
        desc = "Doctor marks cannot be changed. Please do it with that doctor's login account only, or ask an administrator. Only administrators have that access.";
      } else if (e.response?.status === 401) {
        desc = "Your session has expired. Please log in again.";
      } else if (e.response?.data?.error) {
        desc = e.response.data.error;
      }
      toast({ 
        title: "Access Denied / Failed to Update", 
        description: desc, 
        variant: "destructive" 
      });
    }
  });

  const getSpecsArray = (c: any): string[] => {
    if (!c.specializations) return [];
    if (Array.isArray(c.specializations)) return c.specializations;
    if (typeof c.specializations === "string") {
      const s = c.specializations;
      if (s.startsWith("{") || s.startsWith("[")) {
        try {
          const parsed = JSON.parse(s.replace(/^{|}$/g, (m: string) => m === "{" ? "[" : "]"));
          if (Array.isArray(parsed)) return parsed.map(String);
        } catch {}
      }
      return s.split(",").map((x: string) => x.trim()).filter(Boolean);
    }
    return [];
  };

  const filteredCandidates = candidates.filter(c => {
    // 1. Search term match (Name or Code)
    const matchesSearch = 
      c.fullName.toLowerCase().includes(searchTerm.toLowerCase()) ||
      c.candidateCode.toLowerCase().includes(searchTerm.toLowerCase());
    if (!matchesSearch) return false;

    // 2. Specialization match
    if (selectedSpec === "all") return true;
    
    // Check if the candidate has an application for this specialty ID
    const hasApp = c.applications?.some((app: any) => String(app.specialityId) === selectedSpec);
    
    // Check if the candidate has a preference for this specialty ID
    const hasPrefId = c.preferences?.some((p: any) => String(p.specialityId) === selectedSpec);
    
    // Check by name as fallback
    const spec = specialities.find(s => String(s.id) === selectedSpec);
    const hasPrefName = spec ? getSpecsArray(c).some((s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "") === spec.name.toLowerCase().replace(/[^a-z0-9]/g, "")) : false;
    
    return hasApp || hasPrefId || hasPrefName;
  });

  const handleDownload = () => {
    let url = `/api/interviews/scores/export?token=${localStorage.getItem("fellowship_token")}`;
    if (selectedSpec !== "all") {
      url += `&specialityId=${selectedSpec}`;
    }
    window.open(url, "_blank");
  };

  // Find panel doctors mapped to the selected speciality
  const panelDoctors: { doctorId: number; doctorName: string; isMindMatter: boolean }[] = [];
  if (selectedSpec !== "all") {
    const specId = Number(selectedSpec);
    const specPanels = panels.filter(p => p.specialityId === specId);
    specPanels.forEach(p => {
      p.members.forEach(m => {
        if (!panelDoctors.some(d => d.doctorId === m.doctorId)) {
          panelDoctors.push({
            doctorId: m.doctorId,
            doctorName: m.doctorName,
            isMindMatter: p.isMindMatter ?? false
          });
        }
      });
    });
  }

  const mmPanelDoctorIds = new Set(
    panels.filter(p => p.isMindMatter).flatMap(p => p.members.map(m => m.doctorId))
  );

  const isMindMatterScore = (s: { doctorId: number; specialityId: number | null; isMindMatter?: boolean }) => {
    return Boolean(s.isMindMatter) || s.specialityId === null || s.specialityId === undefined || mmPanelDoctorIds.has(s.doctorId);
  };

  // Helper stats
  const totalInView = filteredCandidates.length;
  const gradedCandidates = filteredCandidates.filter(c => {
    const candScores = scores.filter(s => s.candidateId === c.id);
    return candScores.length > 0 || c.psychometricScore !== null;
  });
  const fullyGradedCount = gradedCandidates.length;

  return (
    <div className="space-y-6">
      {/* Marksheet Filter & Info Dashboard */}
      <Card className="border-slate-200/80 shadow-sm rounded-2xl bg-white overflow-hidden">
        <CardContent className="p-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-1">
              <h3 className="font-bold text-lg text-slate-800">Unified Mark Sheet</h3>
              <p className="text-xs text-muted-foreground">
                Consolidated entrance rankings combining written MCQ, clinical VIVA, and Mind Matter evaluations.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {/* Speciality Selector */}
              <div className="w-[220px]">
                <Select value={selectedSpec} onValueChange={setSelectedSpec}>
                  <SelectTrigger className="h-10 rounded-xl bg-slate-50 border-slate-200 focus:ring-orange-500 font-semibold text-slate-700">
                    <SelectValue placeholder="All Specialities" />
                  </SelectTrigger>
                  <SelectContent className="rounded-xl">
                    <SelectItem value="all" className="font-semibold text-slate-750">All Specialities</SelectItem>
                    {specialities.map((s) => (
                      <SelectItem key={s.id} value={String(s.id)} className="text-xs font-semibold text-slate-755">
                        {s.name} ({s.code})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Download Master Spreadsheet Button */}
              <Button 
                onClick={handleDownload}
                className="gap-2 bg-gradient-to-r from-orange-600 to-amber-600 hover:from-orange-700 hover:to-amber-700 text-white font-bold h-10 px-5 rounded-xl text-xs uppercase tracking-wider shadow-md transition-all active:scale-95 duration-150"
              >
                <FileText className="h-4 w-4 text-orange-200" />
                Export Excel Sheet
              </Button>
              <Button
                onClick={() => window.open(`/api/interviews/scores/specialty-export?token=${localStorage.getItem("fellowship_token")}`, "_blank")}
                variant="outline"
                className="gap-2 border-indigo-200 text-indigo-700 hover:bg-indigo-50 font-bold h-10 px-5 rounded-xl text-xs uppercase tracking-wider shadow-sm transition-all active:scale-95 duration-150"
              >
                <FileText className="h-4 w-4 text-indigo-500" />
                Specialty Breakdown
              </Button>
              <Button
                onClick={() => {
                  let url = `/api/candidates/attendance-sheet-pdf?status=eligible&token=${localStorage.getItem("fellowship_token")}`;
                  if (selectedSpec !== "all") url += `&specialityId=${selectedSpec}`;
                  window.open(url, "_blank");
                }}
                variant="outline"
                className="gap-2 border-emerald-200 text-emerald-700 hover:bg-emerald-50 font-bold h-10 px-4 rounded-xl text-xs uppercase tracking-wider shadow-sm transition-all active:scale-95 duration-150"
              >
                <FileText className="h-4 w-4 text-emerald-600" />
                Attendance (PDF)
              </Button>
              <Button
                onClick={() => {
                  let url = `/api/candidates/attendance-sheet-excel?status=eligible&token=${localStorage.getItem("fellowship_token")}`;
                  if (selectedSpec !== "all") url += `&specialityId=${selectedSpec}`;
                  window.open(url, "_blank");
                }}
                variant="outline"
                className="gap-2 border-teal-200 text-teal-700 hover:bg-teal-50 font-bold h-10 px-4 rounded-xl text-xs uppercase tracking-wider shadow-sm transition-all active:scale-95 duration-150"
              >
                <FileText className="h-4 w-4 text-teal-600" />
                Attendance (Excel)
              </Button>
            </div>
          </div>

          {/* Quick Metrics */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mt-6 pt-6 border-t border-slate-100">
            <div className="bg-slate-50/50 rounded-xl p-3.5 border border-slate-100 flex items-center justify-between">
              <div>
                <p className="text-[10px] font-black text-slate-450 uppercase tracking-widest leading-none mb-1">Active Group</p>
                <p className="text-lg font-black text-slate-800">{totalInView} Candidates</p>
              </div>
              <Users className="h-5 w-5 text-slate-400" />
            </div>

            <div className="bg-slate-50/50 rounded-xl p-3.5 border border-slate-100 flex items-center justify-between">
              <div>
                <p className="text-[10px] font-black text-slate-450 uppercase tracking-widest leading-none mb-1">VIVA Evaluated</p>
                <p className="text-lg font-black text-emerald-600">{fullyGradedCount} Candidates</p>
              </div>
              <CheckCircle2 className="h-5 w-5 text-emerald-500" />
            </div>

            <div className="bg-slate-50/50 rounded-xl p-3.5 border border-slate-100 flex items-center justify-between">
              <div>
                <p className="text-[10px] font-black text-slate-450 uppercase tracking-widest leading-none mb-1">Max Aggregate Ceiling</p>
                <p className="text-lg font-black text-indigo-600">100 Total Marks</p>
                <p className="text-[10px] text-slate-500 font-semibold">MCQ 40 + Viva 50 + Mind Matters 10</p>
              </div>
              <Star className="h-5 w-5 text-indigo-500" />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Main List Table */}
      <Card className="border-slate-200/80 shadow-sm rounded-2xl bg-white overflow-hidden">
        <CardHeader className="pb-3 border-b border-slate-100 px-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <CardTitle className="text-sm font-black uppercase tracking-wider text-slate-700 flex items-center gap-2">
            <LayoutGrid className="h-4.5 w-4.5 text-orange-500" /> Candidate Evaluation Grid
          </CardTitle>
          <div className="w-full sm:w-[240px] shrink-0">
            <Input 
              placeholder="Filter by name or code..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="h-8.5 text-xs rounded-lg border-slate-200 bg-slate-50/50 focus:bg-white transition-all font-semibold"
            />
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {filteredCandidates.length === 0 ? (
            <div className="text-center py-16 text-muted-foreground font-semibold">
              <Users className="h-12 w-12 mx-auto text-muted-foreground/30 mb-3" />
              No candidates found matching the active selection.
            </div>
          ) : (
            (() => {
              const selectedSpecObj = selectedSpec !== "all" ? specialities.find(s => String(s.id) === selectedSpec) : null;
              const activeSpecRubric = selectedSpecObj ? getSpecialityRubric(selectedSpecObj.name) : null;
              const showSplitCols = Boolean(activeSpecRubric?.hasSplitMcq);
              return (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/40 text-slate-455 text-[10px] font-black uppercase tracking-widest">
                    <th className="text-left px-6 py-3.5 font-black">Candidate</th>
                    <th className="text-center px-4 py-3.5 font-black w-24">Code</th>
                    {showSplitCols ? (
                      <>
                        <th className="text-right px-4 py-3.5 font-black w-28">Common (/25)</th>
                        <th className="text-right px-4 py-3.5 font-black w-28">Spec (/15)</th>
                      </>
                    ) : (
                      <th className="text-right px-4 py-3.5 font-black w-28">
                        {activeSpecRubric ? `MCQ (/${activeSpecRubric.mcqMax})` : "MCQ"}
                      </th>
                    )}
                    <th className="text-right px-4 py-3.5 font-black w-36">
                      {activeSpecRubric ? `VIVA (/${activeSpecRubric.vivaMax})` : "VIVA"}
                    </th>
                    <th className="text-right px-4 py-3.5 font-black w-36">Mind Matter (Max 10)</th>
                    <th className="text-right px-6 py-3.5 font-black w-32">Total (Max {FELLOWSHIP_TOTAL_MAX})</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-slate-700 font-semibold animate-in fade-in duration-300">
                  {filteredCandidates.flatMap((c) => {
                    const candSpecsNames = getSpecsArray(c);
                    const rowSpecialities: { specId: number | undefined; specName: string }[] = [];
                    const addSpecEntry = (specId?: number | null, fallbackName?: string | null) => {
                      if (!specId && !fallbackName) return;
                      const specObj = specId
                        ? specialities.find(s => s.id === specId)
                        : specialities.find(
                            s => s.name.toLowerCase().replace(/[^a-z0-9]/g, "") === String(fallbackName).toLowerCase().replace(/[^a-z0-9]/g, "")
                          );
                      const resolvedId = specObj?.id ?? (specId || undefined);
                      const resolvedName = specObj?.name ?? (fallbackName ? String(fallbackName) : "Speciality");
                      if (rowSpecialities.some(r => (resolvedId && r.specId === resolvedId) || r.specName.toLowerCase() === resolvedName.toLowerCase())) {
                        return;
                      }
                      rowSpecialities.push({ specId: resolvedId, specName: resolvedName });
                    };

                    (c.applications || []).forEach((app: any) => addSpecEntry(app.specialityId, app.specialityName));
                    (c.preferences || []).forEach((p: any) => addSpecEntry(p.specialityId, p.specialityName));
                    candSpecsNames.forEach((nm: string) => addSpecEntry(undefined, nm));

                    const visibleRows = selectedSpec !== "all"
                      ? (() => {
                          const targetId = Number(selectedSpec);
                          const matched = rowSpecialities.find(r => r.specId === targetId);
                          if (matched) return [matched];
                          const sObj = specialities.find(s => s.id === targetId);
                          return [{ specId: targetId, specName: sObj?.name ?? "Selected Speciality" }];
                        })()
                      : (rowSpecialities.length > 0 ? rowSpecialities : [{ specId: undefined, specName: "General" }]);

                    // Mind Matter is evaluated ONCE per candidate across all specialities
                    const candidateMmScores = scores
                      .filter(s => s.candidateId === c.id && isMindMatterScore(s))
                      .sort((a, b) => new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime());
                    const latestMmScore = candidateMmScores.length > 0
                      ? Number(candidateMmScores[candidateMmScores.length - 1].score)
                      : null;
                    const mindMatterScore = latestMmScore !== null
                      ? latestMmScore
                      : (c.psychometricScore !== null && c.psychometricScore !== undefined ? Number(c.psychometricScore) : null);

                    const fallbackMcqScore = c.mcqScore !== null && c.mcqScore !== undefined ? Number(c.mcqScore) : null;

                    return visibleRows.map((rowSpec, rowIdx) => {
                      const currentSpecId = rowSpec.specId;
                      const rowRubric = getSpecialityRubric(rowSpec.specName);
                      const perSpecParts = currentSpecId ? c.mcqPartsBySpec?.[currentSpecId] : undefined;
                      const perSpecMcq = currentSpecId && c.mcqScoresBySpec?.[currentSpecId] !== undefined
                        ? Number(c.mcqScoresBySpec[currentSpecId])
                        : undefined;
                      const rowMcqScore = perSpecMcq !== undefined ? perSpecMcq : fallbackMcqScore;
                      const rowCommonScore = perSpecParts?.commonScore != null ? Number(perSpecParts.commonScore) : null;
                      const rowSpecPartScore = perSpecParts?.specialityPartScore != null ? Number(perSpecParts.specialityPartScore) : null;

                      // VIVA scores belong strictly to this row's speciality
                      const candidateVivaScores = scores
                        .filter(s =>
                          s.candidateId === c.id &&
                          !isMindMatterScore(s) &&
                          (currentSpecId ? s.specialityId === currentSpecId : true)
                        )
                        .sort((a, b) => new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime());

                      const specScoreFromCandidate = currentSpecId && c.specialityScores?.[String(currentSpecId)]?.score != null
                        ? Number(c.specialityScores[String(currentSpecId)].score)
                        : null;
                      const avgViva = candidateVivaScores.length > 0
                        ? Number(candidateVivaScores[candidateVivaScores.length - 1].score)
                        : specScoreFromCandidate;

                      const totalScore = (rowMcqScore !== null || avgViva !== null || mindMatterScore !== null)
                        ? (rowMcqScore ?? 0) + (avgViva ?? 0) + (mindMatterScore ?? 0)
                        : null;

                      return (
                        <tr key={`${c.id}-${currentSpecId ?? rowIdx}`} className="hover:bg-slate-50/60 transition-colors">
                          <td className="px-6 py-4">
                            <div>
                              <p className="font-bold text-slate-800 text-sm leading-tight">{c.fullName}</p>
                              <div className="flex flex-wrap items-center gap-1.5 mt-1">
                                <Badge
                                  variant="outline"
                                  className="text-[9px] font-black uppercase px-2 py-0.5 tracking-wider bg-indigo-50 border-indigo-200 text-indigo-700 rounded-md"
                                >
                                  {rowSpec.specName} (MCQ /{rowRubric.mcqMax} · Viva /{rowRubric.vivaMax})
                                </Badge>
                                {rowSpecialities.length > 1 && (
                                  <span className="text-[10px] font-semibold text-slate-400">
                                    (Multi-speciality: {rowSpecialities.length})
                                  </span>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-4 text-center">
                            <span className="font-mono text-xs text-slate-500 uppercase font-black bg-slate-100 px-2 py-1 rounded-md border border-slate-200/30">
                              {c.candidateCode}
                            </span>
                          </td>
                          {showSplitCols ? (
                            <>
                              <td className="px-4 py-4 text-right">
                                <EditableCell
                                  value={rowCommonScore}
                                  max={25}
                                  canEdit={canEdit}
                                  onSave={async (val) => {
                                    await updateScoreMutation.mutateAsync({
                                      candidateId: c.id,
                                      commonScore: val,
                                      specialityId: currentSpecId ?? null,
                                    });
                                  }}
                                />
                              </td>
                              <td className="px-4 py-4 text-right">
                                <EditableCell
                                  value={rowSpecPartScore}
                                  max={15}
                                  canEdit={canEdit}
                                  onSave={async (val) => {
                                    await updateScoreMutation.mutateAsync({
                                      candidateId: c.id,
                                      specialityPartScore: val,
                                      specialityId: currentSpecId ?? null,
                                    });
                                  }}
                                />
                              </td>
                            </>
                          ) : (
                            <td className="px-4 py-4 text-right">
                              <EditableCell
                                value={rowMcqScore}
                                max={rowRubric.mcqMax}
                                canEdit={canEdit}
                                onSave={async (val) => {
                                  await updateScoreMutation.mutateAsync({
                                    candidateId: c.id,
                                    mcqScore: val,
                                    specialityId: currentSpecId ?? null,
                                  });
                                }}
                              />
                            </td>
                          )}
                          <td className="px-4 py-4 text-right">
                            <div className="flex flex-col items-end gap-1">
                              <EditableCell
                                value={avgViva}
                                max={rowRubric.vivaMax}
                                canEdit={canEdit}
                                onSave={async (val) => {
                                  await updateScoreMutation.mutateAsync({
                                    candidateId: c.id,
                                    vivaScore: val,
                                    specialityId: currentSpecId ?? null,
                                  });
                                }}
                              />
                              {(avgViva !== null || canEdit) && (
                                <button
                                  onClick={() => setVivaDialogOpen({ candidate: c, specialityId: currentSpecId })}
                                  className="text-[9px] text-slate-450 hover:text-indigo-600 hover:underline font-bold"
                                  title="Click to view auditor breakdown details"
                                >
                                  View Details
                                </button>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-4 text-right">
                            <EditableCell
                              value={mindMatterScore}
                              max={10}
                              canEdit={canEdit}
                              onSave={async (val) => {
                                await updateScoreMutation.mutateAsync({ candidateId: c.id, psychometricScore: val });
                              }}
                            />
                          </td>
                          <td className="px-6 py-4 text-right">
                            {totalScore !== null ? (
                              <Badge className="bg-slate-900 text-white font-mono font-bold text-sm tracking-wide shadow-sm hover:bg-slate-950 px-3 py-1 rounded-lg">
                                {totalScore.toFixed(1)}
                              </Badge>
                            ) : (
                              <span className="text-slate-400 font-mono">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    });
                  })}
                </tbody>
              </table>
            </div>
              );
            })()
          )}
        </CardContent>
      </Card>

      {/* ── VIVA Marks Breakdown & Auditor Modal ── */}
      {vivaDialogOpen && (
        <VivaScoresDialog
          candidate={vivaDialogOpen.candidate}
          specialityIdOverride={vivaDialogOpen.specialityId}
          open={!!vivaDialogOpen}
          onClose={() => setVivaDialogOpen(null)}
          scores={scores}
          doctors={doctors}
          selectedSpec={selectedSpec}
          specialities={specialities}
          updateScoreMutation={updateScoreMutation}
          panels={panels}
        />
      )}
    </div>
  );
}

/* ─── Premium VIVA Marks Breakdown & Auditor Dialog Component ─── */
function VivaScoresDialog({
  candidate,
  open,
  onClose,
  scores,
  doctors,
  selectedSpec,
  specialities,
  updateScoreMutation,
  panels = [],
  specialityIdOverride,
}: {
  candidate: any;
  open: boolean;
  onClose: () => void;
  scores: any[];
  doctors: any[];
  selectedSpec: string;
  specialities: any[];
  updateScoreMutation: any;
  panels?: Panel[];
  specialityIdOverride?: number;
}) {
  const [newDoctorId, setNewDoctorId] = useState<string>("");
  const [newScore, setNewScore] = useState<string>("");
  const [tempScores, setTempScores] = useState<Record<number, string>>({});
  const [isSubmittingNew, setIsSubmittingNew] = useState(false);
  const [savingDoctorId, setSavingDoctorId] = useState<number | null>(null);

  // Determine the target specialityId for the candidate
  const getSpecsArray = (c: any): string[] => {
    if (!c.specializations) return [];
    if (Array.isArray(c.specializations)) return c.specializations;
    if (typeof c.specializations === "string") {
      const s = c.specializations;
      if (s.startsWith("{") || s.startsWith("[")) {
        try {
          const parsed = JSON.parse(s.replace(/^{|}$/g, (m: string) => m === "{" ? "[" : "]"));
          if (Array.isArray(parsed)) return parsed.map(String);
        } catch {}
      }
      return s.split(",").map((x: string) => x.trim()).filter(Boolean);
    }
    return [];
  };

  const mmDoctorIds = new Set(
    panels.filter(p => p.isMindMatter).flatMap(p => p.members.map(m => m.doctorId))
  );
  const isMMScoreEntry = (s: any) =>
    Boolean(s.isMindMatter) || s.specialityId === null || s.specialityId === undefined || mmDoctorIds.has(s.doctorId);

  const candSpecs = getSpecsArray(candidate);
  const targetAppSpecId = candidate.applications?.[0]?.specialityId;
  const targetPrefSpec = specialities.find((s: any) => candSpecs.some((cs: string) => cs.toLowerCase() === s.name.toLowerCase()));
  const specialityId = specialityIdOverride ?? (selectedSpec !== "all" ? Number(selectedSpec) : (targetAppSpecId ?? targetPrefSpec?.id));
  const specialityName = specialities.find((s: any) => s.id === specialityId)?.name ?? "Speciality Interview";

  // Filter existing VIVA scores for this candidate and speciality (never include Mind Matter)
  const candidateScores = scores.filter(
    (s) => s.candidateId === candidate.id && !isMMScoreEntry(s) && (specialityId ? s.specialityId === specialityId : true)
  );

  const isMMPanel = panels.some(p => p.specialityId === specialityId && p.isMindMatter === true);
  const maxVal = isMMPanel ? 10 : getSpecialityRubric(specialityName).vivaMax;

  // Set up temporary scores state for editing inputs
  useEffect(() => {
    const initialTemp: Record<number, string> = {};
    candidateScores.forEach((s) => {
      initialTemp[s.doctorId] = String(s.score);
    });
    setTempScores(initialTemp);
  }, [scores, candidate.id, specialityId]);

  // Doctors who have already scored this candidate
  const alreadyScoredDoctorIds = candidateScores.map((s) => s.doctorId);
  // Remaining doctors who can be added
  const remainingDoctors = doctors.filter((d) => !alreadyScoredDoctorIds.includes(d.doctorId));

  const handleUpdateScore = async (doctorId: number) => {
    const valStr = tempScores[doctorId]?.trim();
    if (valStr === undefined || valStr === "") return;
    const val = parseFloat(valStr);
    if (isNaN(val) || val < 0 || val > maxVal) {
      // Reset to original score
      const original = candidateScores.find(s => s.doctorId === doctorId)?.score;
      setTempScores(prev => ({ ...prev, [doctorId]: original !== undefined ? String(original) : "" }));
      return;
    }

    // Skip update if value hasn't changed
    const originalScore = candidateScores.find(s => s.doctorId === doctorId)?.score;
    if (originalScore !== undefined && val === originalScore) {
      return;
    }

    setSavingDoctorId(doctorId);
    try {
      await updateScoreMutation.mutateAsync({
        candidateId: candidate.id,
        vivaScore: val,
        targetDoctorId: doctorId,
        specialityId,
      });
    } catch {}
    setSavingDoctorId(null);
  };

  const handleDeleteScore = async (doctorId: number, doctorName: string) => {
    if (!window.confirm(`Are you sure you want to remove the score given by ${doctorName}?`)) {
      return;
    }
    setSavingDoctorId(doctorId);
    try {
      await updateScoreMutation.mutateAsync({
        candidateId: candidate.id,
        vivaScore: null,
        targetDoctorId: doctorId,
        specialityId,
      });
    } catch {}
    setSavingDoctorId(null);
  };

  const handleAddNewScore = async () => {
    if (!newDoctorId || !newScore.trim()) return;
    const val = parseFloat(newScore);
    if (isNaN(val) || val < 0 || val > maxVal) return;

    setIsSubmittingNew(true);
    try {
      await updateScoreMutation.mutateAsync({
        candidateId: candidate.id,
        vivaScore: val,
        targetDoctorId: Number(newDoctorId),
        specialityId,
      });
      setNewDoctorId("");
      setNewScore("");
    } catch {}
    setIsSubmittingNew(false);
  };

  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <DialogContent className="max-w-xl rounded-2xl border-slate-100 shadow-xl bg-white p-6 gap-0">
        <DialogHeader className="pb-4 border-b border-slate-100">
          <DialogTitle className="text-slate-800 font-black text-lg flex items-center gap-2">
            <Stethoscope className="h-5 w-5 text-orange-500" />
            VIVA Score Breakdown
          </DialogTitle>
          <div className="mt-2.5 bg-slate-50 border border-slate-100 rounded-xl p-3 flex justify-between items-center text-xs">
            <div>
              <p className="text-[10px] font-black text-slate-400 uppercase tracking-wider mb-0.5">Candidate</p>
              <p className="font-bold text-slate-800 text-sm">{candidate.fullName}</p>
            </div>
            <div className="text-right">
              <p className="text-[10px] font-black text-slate-400 uppercase tracking-wider mb-0.5">Specialization</p>
              <Badge className="bg-orange-50 hover:bg-orange-100 text-orange-700 font-bold border-orange-200/50 rounded-md">
                {specialityName}
              </Badge>
            </div>
          </div>
        </DialogHeader>

        <div className="py-5 space-y-6 max-h-[350px] overflow-y-auto pr-1">
          {/* List of existing doctor scores */}
          <div className="space-y-3">
            <h4 className="text-[10px] font-black uppercase text-slate-400 tracking-widest leading-none mb-1">
              Panel Evaluations ({candidateScores.length})
            </h4>

            {candidateScores.length === 0 ? (
              <div className="text-center py-8 rounded-xl bg-slate-50/50 border border-dashed border-slate-200/60 text-muted-foreground text-xs font-semibold">
                No doctor marks submitted for this candidate yet.
              </div>
            ) : (
              <div className="space-y-2.5">
                {candidateScores.map((s) => {
                  const isSavingRow = savingDoctorId === s.doctorId;
                  const isModified = tempScores[s.doctorId] !== undefined && tempScores[s.doctorId] !== String(s.score);

                  return (
                    <div 
                      key={s.doctorId} 
                      className="flex items-center justify-between p-3 rounded-xl border border-slate-100 bg-white transition-all shadow-sm hover:shadow-md"
                    >
                      <div className="flex flex-col">
                        <span className="font-bold text-slate-800 text-sm leading-snug">{s.doctorName}</span>
                        <span className="text-[10px] font-medium text-slate-400">
                          Evaluated: {new Date(s.submittedAt).toLocaleDateString()} {new Date(s.submittedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {/* Score input field */}
                        <div className="relative flex items-center">
                          <Input
                            type="number"
                            step="0.5"
                            min="0"
                            max={maxVal}
                            className="w-20 h-9 font-mono font-bold text-right text-xs pr-7 border-slate-200 focus:ring-orange-500 rounded-lg"
                            value={tempScores[s.doctorId] !== undefined ? tempScores[s.doctorId] : ""}
                            onChange={(e) => setTempScores({ ...tempScores, [s.doctorId]: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") handleUpdateScore(s.doctorId);
                              if (e.key === "Escape") {
                                setTempScores({ ...tempScores, [s.doctorId]: String(s.score) });
                              }
                            }}
                            onBlur={() => handleUpdateScore(s.doctorId)}
                            disabled={isSavingRow}
                          />
                          <span className="absolute right-2 text-[9px] font-black text-slate-400">/{maxVal}</span>
                        </div>

                        {/* Save Button (only visible if modified) */}
                        {isModified && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => handleUpdateScore(s.doctorId)}
                            className="h-9 px-2.5 text-xs text-emerald-600 border-emerald-200 hover:bg-emerald-50 hover:border-emerald-300 rounded-lg font-bold"
                            disabled={isSavingRow}
                          >
                            Save
                          </Button>
                        )}

                        {/* Delete Score Button */}
                        <Button
                          size="icon"
                          variant="ghost"
                          onClick={() => handleDeleteScore(s.doctorId, s.doctorName)}
                          className="h-9 w-9 text-slate-450 hover:text-red-650 hover:bg-red-50 rounded-lg transition-all shrink-0"
                          disabled={isSavingRow}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Add a new doctor score directly */}
          {remainingDoctors.length > 0 && (
            <div className="pt-4 border-t border-slate-100 space-y-3">
              <h4 className="text-[10px] font-black uppercase text-slate-400 tracking-widest leading-none mb-1">
                Record Mark for another Doctor
              </h4>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                {/* Doctor Selection */}
                <div className="flex-1 min-w-[180px]">
                  <Select value={newDoctorId} onValueChange={setNewDoctorId}>
                    <SelectTrigger className="h-9 rounded-lg bg-slate-50 border-slate-200 text-xs font-semibold text-slate-700">
                      <SelectValue placeholder="Choose doctor..." />
                    </SelectTrigger>
                    <SelectContent className="rounded-xl">
                      {remainingDoctors.map((d) => (
                        <SelectItem key={d.doctorId} value={String(d.doctorId)} className="text-xs font-semibold text-slate-755">
                          {d.doctorName}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* Score Input */}
                <div className="relative flex items-center w-full sm:w-28 shrink-0">
                  <Input
                    type="number"
                    step="0.5"
                    min="0"
                    max={maxVal}
                    placeholder="Score"
                    className="h-9 font-mono font-bold text-right text-xs pr-7 border-slate-200 focus:ring-orange-500 rounded-lg w-full"
                    value={newScore}
                    onChange={(e) => setNewScore(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleAddNewScore();
                    }}
                    disabled={isSubmittingNew}
                  />
                  <span className="absolute right-2 text-[9px] font-black text-slate-400">/{maxVal}</span>
                </div>

                {/* Add button */}
                <Button
                  onClick={handleAddNewScore}
                  className="h-9 px-4 bg-orange-600 hover:bg-orange-700 text-white font-bold text-xs rounded-lg uppercase tracking-wider shrink-0"
                  disabled={!newDoctorId || !newScore.trim() || isSubmittingNew}
                >
                  {isSubmittingNew ? "Adding..." : "Add"}
                </Button>
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="pt-4 border-t border-slate-100 flex items-center justify-end">
          <Button 
            onClick={onClose}
            className="h-10 px-6 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl text-xs uppercase tracking-wider transition-all"
          >
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

