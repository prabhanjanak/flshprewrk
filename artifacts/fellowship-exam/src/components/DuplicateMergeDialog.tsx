import { useState, useEffect, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "./ui/dialog";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import {
  GitMerge,
  ShieldCheck,
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Loader2,
  Search,
  RefreshCw,
} from "lucide-react";
import { useToast } from "../hooks/use-toast";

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

export interface DuplicateDetectionResponse {
  groups: DuplicateCandidateGroup[];
  totalDuplicatesCount: number;
}

export interface BasicCandidateOption {
  id: number;
  candidateCode: string;
  fullName: string;
  email: string;
  specializations: string[];
  mcqScore?: number | null;
  psychometricScore?: number | null;
  isAbsent?: boolean;
}

interface DuplicateMergeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  candidates: BasicCandidateOption[];
  initialPrimaryId?: number | null;
  initialSecondaryId?: number | null;
}

export function DuplicateMergeDialog({
  open,
  onOpenChange,
  candidates,
  initialPrimaryId = null,
  initialSecondaryId = null,
}: DuplicateMergeDialogProps) {
  const { toast } = useToast();
  const qc = useQueryClient();

  const [selectedPrimaryByGroup, setSelectedPrimaryByGroup] = useState<Record<string, number>>({});
  const [mergingGroupKey, setMergingGroupKey] = useState<string | null>(null);
  const [manualSearch, setManualSearch] = useState("");
  const [primaryMergeId, setPrimaryMergeId] = useState<number | null>(initialPrimaryId);
  const [secondaryMergeId, setSecondaryMergeId] = useState<number | null>(initialSecondaryId);

  useEffect(() => {
    if (open) {
      if (initialPrimaryId !== undefined) setPrimaryMergeId(initialPrimaryId);
      if (initialSecondaryId !== undefined) setSecondaryMergeId(initialSecondaryId);
    }
  }, [open, initialPrimaryId, initialSecondaryId]);

  const {
    data: dupData,
    isLoading: isScanning,
    refetch: refetchDuplicates,
    isFetching: isRefetching,
  } = useQuery<DuplicateDetectionResponse>({
    queryKey: ["candidate-duplicates"],
    queryFn: () => api.get<DuplicateDetectionResponse>("/candidates/duplicates"),
    enabled: open,
    staleTime: 10_000,
  });

  const invalidateAfterMerge = () => {
    qc.invalidateQueries({ queryKey: ["candidate-duplicates"] });
    qc.invalidateQueries({ queryKey: ["candidates"] });
    qc.invalidateQueries({ queryKey: ["rankings"] });
    qc.invalidateQueries({ queryKey: ["interview-scores"] });
    qc.invalidateQueries({ queryKey: ["doctor-assignments"] });
    qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
    qc.invalidateQueries({ queryKey: ["application-submissions"] });
    qc.invalidateQueries({ queryKey: ["panel-queue"] });
  };

  const mergePairMutation = useMutation({
    mutationFn: async (vars: { primaryId: number; secondaryId: number; groupKey?: string }) => {
      setMergingGroupKey(vars.groupKey || "manual");
      return api.post<{ success: boolean; message: string }>("/candidates/merge", {
        primaryId: vars.primaryId,
        secondaryId: vars.secondaryId,
        deleteSecondary: true,
      });
    },
    onSuccess: (res, vars) => {
      setMergingGroupKey(null);
      toast({
        title: "Safe Merge Complete",
        description: res.message || "Merged candidate profiles and preserved all scores.",
      });
      invalidateAfterMerge();
      if (!vars.groupKey) {
        setPrimaryMergeId(null);
        setSecondaryMergeId(null);
        onOpenChange(false);
      }
    },
    onError: (err: any) => {
      setMergingGroupKey(null);
      toast({
        title: "Safe Merge Failed",
        description: err.message || "Could not merge candidate profiles.",
        variant: "destructive",
      });
    },
  });

  const filteredManualCandidates = useMemo(() => {
    const q = manualSearch.trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter(
      (c) =>
        c.fullName.toLowerCase().includes(q) ||
        c.candidateCode.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q)
    );
  }, [candidates, manualSearch]);

  const groups = dupData?.groups || [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-4xl max-h-[90vh] overflow-y-auto rounded-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center justify-between gap-2 text-slate-900 text-lg font-bold pr-6">
            <span className="flex items-center gap-2">
              <GitMerge className="w-5 h-5 text-orange-600" />
              Safe Merge Duplicate Candidates
              {groups.length > 0 && (
                <Badge className="bg-amber-100 text-amber-800 border-amber-200 font-bold text-xs">
                  {groups.length} group{groups.length === 1 ? "" : "s"} found
                </Badge>
              )}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => refetchDuplicates()}
              disabled={isScanning || isRefetching}
              className="h-8 text-xs font-semibold rounded-lg gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefetching ? "animate-spin" : ""}`} />
              Rescan
            </Button>
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-5 py-1">
          {/* Guarantee Notice */}
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5 text-xs text-emerald-900 flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Transactional Lossless Merge Guarantee</p>
              <p className="mt-0.5 text-emerald-800 leading-relaxed">
                Merging combines all <strong>speciality MCQ scores</strong> (including 25 + 15 splits),{" "}
                <strong>Viva scores</strong>, <strong>Mind Matters scores</strong>, specializations, panel queues,
                and application links onto the Primary profile inside a single database transaction before removing
                the duplicate roll number.
              </p>
            </div>
          </div>

          {/* Section 1: Auto-Detected Duplicate Groups */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Detected Duplicate / Extra Roll Numbers
              </h3>
            </div>

            {isScanning ? (
              <div className="border border-slate-200 rounded-xl p-8 flex items-center justify-center gap-2 text-sm text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin text-orange-600" />
                Scanning candidates, application links, phones, and entered marks...
              </div>
            ) : groups.length === 0 ? (
              <div className="border border-emerald-200 bg-emerald-50/40 rounded-xl p-5 flex items-center gap-3 text-sm text-emerald-800">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                <span>
                  No duplicate names, phone numbers, emails, or orphan roll numbers were automatically detected.
                  You can still manually merge two records below if needed.
                </span>
              </div>
            ) : (
              <div className="space-y-3">
                {groups.map((grp) => {
                  const chosenPrimaryId =
                    selectedPrimaryByGroup[grp.groupKey] ?? grp.recommendedPrimaryId;
                  const primaryMember =
                    grp.members.find((m) => m.id === chosenPrimaryId) || grp.members[0];
                  const secondaryMembers = grp.members.filter((m) => m.id !== primaryMember.id);
                  const nextSecondary = secondaryMembers[0];
                  const isNameOnlyMatch =
                    grp.matchReasons.includes("Same Name") &&
                    !grp.matchReasons.includes("Same Email") &&
                    !grp.matchReasons.includes("Same Phone");

                  return (
                    <div
                      key={grp.groupKey}
                      className="border border-slate-200 rounded-xl bg-white shadow-sm overflow-hidden"
                    >
                      <div className="bg-slate-50 border-b border-slate-200 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-sm text-slate-900">
                            {primaryMember.fullName}
                          </span>
                          {grp.matchReasons.map((reason) => (
                            <Badge
                              key={reason}
                              variant="outline"
                              className={
                                reason === "Extra Record Missing From Application List"
                                  ? "bg-rose-50 text-rose-700 border-rose-200 text-[10px] font-bold"
                                  : reason === "Same Phone" || reason === "Same Email"
                                  ? "bg-amber-50 text-amber-800 border-amber-200 text-[10px] font-bold"
                                  : "bg-slate-100 text-slate-700 border-slate-300 text-[10px] font-semibold"
                              }
                            >
                              {reason}
                            </Badge>
                          ))}
                        </div>

                        {nextSecondary && (
                          <div className="flex items-center gap-2">
                            {grp.members.length === 2 && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() =>
                                  setSelectedPrimaryByGroup((prev) => ({
                                    ...prev,
                                    [grp.groupKey]: nextSecondary.id,
                                  }))
                                }
                                className="h-7 px-2.5 text-xs font-semibold text-slate-600 hover:text-slate-900 gap-1"
                              >
                                <ArrowRightLeft className="w-3.5 h-3.5" />
                                Swap Keep
                              </Button>
                            )}
                            <Button
                              type="button"
                              size="sm"
                              disabled={mergingGroupKey !== null}
                              onClick={() =>
                                mergePairMutation.mutate({
                                  primaryId: primaryMember.id,
                                  secondaryId: nextSecondary.id,
                                  groupKey: grp.groupKey,
                                })
                              }
                              className="h-8 px-3 text-xs font-bold bg-orange-600 hover:bg-orange-700 text-white rounded-lg gap-1.5"
                            >
                              {mergingGroupKey === grp.groupKey ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <GitMerge className="w-3.5 h-3.5" />
                              )}
                              Keep {primaryMember.candidateCode} & Merge {nextSecondary.candidateCode}
                            </Button>
                          </div>
                        )}
                      </div>

                      {isNameOnlyMatch && (
                        <div className="px-4 py-1.5 bg-amber-50/70 border-b border-amber-100 text-[11px] text-amber-800 flex items-center gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                          Matched by name only (different email/phone) — confirm email/phone/application status before merging if these could be two different applicants.
                        </div>
                      )}

                      <div className="p-3 grid grid-cols-1 md:grid-cols-2 gap-3">
                        {grp.members.map((m) => {
                          const isPrimary = m.id === primaryMember.id;
                          return (
                            <div
                              key={m.id}
                              className={`rounded-lg border p-3 text-xs transition-all ${
                                isPrimary
                                  ? "border-emerald-300 bg-emerald-50/40"
                                  : "border-orange-200 bg-orange-50/30"
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2 mb-2">
                                <div>
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="font-mono font-bold text-slate-900">
                                      {m.candidateCode}
                                    </span>
                                    <Badge
                                      className={
                                        isPrimary
                                          ? "bg-emerald-600 text-white text-[10px] px-1.5 py-0"
                                          : "bg-orange-600 text-white text-[10px] px-1.5 py-0"
                                      }
                                    >
                                      {isPrimary ? "KEEP PRIMARY" : "MERGE & REMOVE"}
                                    </Badge>
                                    {m.id === grp.recommendedPrimaryId && (
                                      <Badge
                                        variant="outline"
                                        className="text-[10px] border-emerald-300 text-emerald-700 bg-white px-1.5 py-0"
                                      >
                                        Recommended
                                      </Badge>
                                    )}
                                  </div>
                                  <div className="font-semibold text-slate-800 mt-0.5">{m.fullName}</div>
                                </div>
                                {!isPrimary && (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() =>
                                      setSelectedPrimaryByGroup((prev) => ({
                                        ...prev,
                                        [grp.groupKey]: m.id,
                                      }))
                                    }
                                    className="h-6 px-2 text-[10px] font-bold bg-white"
                                  >
                                    Keep This Instead
                                  </Button>
                                )}
                              </div>

                              <div className="space-y-1 text-slate-600">
                                <div>
                                  <span className="font-semibold text-slate-700">Email:</span> {m.email}
                                </div>
                                <div>
                                  <span className="font-semibold text-slate-700">Phone:</span>{" "}
                                  {m.phone || "—"}
                                </div>
                                <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                                  {m.isOrphan ? (
                                    <Badge className="bg-rose-100 text-rose-800 border-rose-200 text-[10px]">
                                      Not in Application List (Orphan)
                                    </Badge>
                                  ) : (
                                    <Badge className="bg-sky-100 text-sky-800 border-sky-200 text-[10px]">
                                      In Application List ({m.submissionCount})
                                    </Badge>
                                  )}
                                  <Badge variant="outline" className="text-[10px] capitalize">
                                    {m.status}
                                  </Badge>
                                  {m.isAbsent && (
                                    <Badge className="bg-slate-800 text-white text-[10px]">
                                      Absent
                                    </Badge>
                                  )}
                                </div>
                                <div className="pt-1 flex flex-wrap gap-1">
                                  {m.specialities.length > 0 ? (
                                    m.specialities.map((sp) => (
                                      <Badge
                                        key={sp}
                                        variant="secondary"
                                        className="text-[10px] bg-white border border-slate-200 text-slate-700"
                                      >
                                        {sp}
                                      </Badge>
                                    ))
                                  ) : (
                                    <span className="text-[11px] text-slate-400 italic">No preferences</span>
                                  )}
                                </div>
                                <div className="pt-1 border-t border-slate-200/70 mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
                                  <span>
                                    <strong>MCQ:</strong>{" "}
                                    {m.mcqScoresBySpec.length > 0
                                      ? m.mcqScoresBySpec
                                          .map((s) =>
                                            s.commonScore != null || s.specialityPartScore != null
                                              ? `${s.specialityName}: ${s.score} (${s.commonScore ?? 0}+${s.specialityPartScore ?? 0})`
                                              : `${s.specialityName}: ${s.score}`
                                          )
                                          .join(", ")
                                      : m.mcqScore != null
                                      ? `Legacy ${m.mcqScore}`
                                      : "None"}
                                  </span>
                                  <span>
                                    <strong>Viva Entries:</strong> {m.vivaCount}
                                  </span>
                                  {m.psychometricScore && (
                                    <span>
                                      <strong>Mind Matters:</strong> {m.psychometricScore}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Section 2: Manual Pair Selector */}
          <div className="border border-slate-200 rounded-xl p-4 bg-slate-50/70 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                Manual Safe Merge (Any Two Profiles)
              </h3>
              <div className="relative w-56">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                <Input
                  value={manualSearch}
                  onChange={(e) => setManualSearch(e.target.value)}
                  placeholder="Filter name, roll no, email..."
                  className="h-8 pl-8 text-xs bg-white rounded-lg"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <Label className="text-[11px] font-bold text-slate-700 mb-1.5 block">
                  1. Primary Profile (KEEP THIS ONE)
                </Label>
                <Select
                  value={primaryMergeId ? String(primaryMergeId) : ""}
                  onValueChange={(val) => setPrimaryMergeId(Number(val))}
                >
                  <SelectTrigger className="rounded-lg h-10 bg-white text-xs">
                    <SelectValue placeholder="Choose primary candidate..." />
                  </SelectTrigger>
                  <SelectContent className="max-h-64">
                    {filteredManualCandidates.map((c) => (
                      <SelectItem key={c.id} value={String(c.id)}>
                        {c.candidateCode} — {c.fullName} ({c.email})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div>
                <Label className="text-[11px] font-bold text-slate-700 mb-1.5 block">
                  2. Duplicate Profile (MERGE & DELETE)
                </Label>
                <Select
                  value={secondaryMergeId ? String(secondaryMergeId) : ""}
                  onValueChange={(val) => setSecondaryMergeId(Number(val))}
                >
                  <SelectTrigger className="rounded-lg h-10 bg-white text-xs">
                    <SelectValue placeholder="Choose duplicate candidate..." />
                  </SelectTrigger>
                  <SelectContent className="max-h-64">
                    {filteredManualCandidates
                      .filter((c) => c.id !== primaryMergeId)
                      .map((c) => (
                        <SelectItem key={c.id} value={String(c.id)}>
                          {c.candidateCode} — {c.fullName} ({c.email})
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="flex justify-end">
              <Button
                type="button"
                disabled={
                  !primaryMergeId ||
                  !secondaryMergeId ||
                  primaryMergeId === secondaryMergeId ||
                  mergingGroupKey !== null
                }
                onClick={() => {
                  if (primaryMergeId && secondaryMergeId) {
                    mergePairMutation.mutate({
                      primaryId: primaryMergeId,
                      secondaryId: secondaryMergeId,
                    });
                  }
                }}
                className="bg-slate-900 hover:bg-slate-800 text-white rounded-lg h-9 px-4 text-xs font-bold gap-1.5"
              >
                {mergingGroupKey === "manual" ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <GitMerge className="w-3.5 h-3.5 text-orange-400" />
                )}
                Safe Merge Selected Pair
              </Button>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} className="rounded-xl">
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
