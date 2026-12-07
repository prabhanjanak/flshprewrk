import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { useProgram } from "../contexts/ProgramContext";
import { useToast } from "../hooks/use-toast";
import { McqMarksTab } from "../components/McqMarksTab";
import { Sparkles, Loader2 } from "lucide-react";

export default function McqMarksPage() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { activeProgramId } = useProgram();

  const { data: candidates = [], isLoading: candsLoading } = useQuery<any[]>({
    queryKey: ["candidates", activeProgramId],
    queryFn: () => api.get<any[]>(activeProgramId ? `/candidates?programId=${activeProgramId}` : "/candidates"),
  });

  const { data: specialities = [], isLoading: specsLoading } = useQuery<{ id: number; name: string; code: string }[]>({
    queryKey: ["specialities", activeProgramId],
    queryFn: () => api.get<{ id: number; name: string; code: string }[]>(
      activeProgramId ? `/specialities?programId=${activeProgramId}` : "/specialities"
    ),
  });

  return (
    <div className="min-h-screen bg-[#fafafa] dark:bg-black p-4 md:p-8 space-y-6 animate-in fade-in duration-500">
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#0a1b33] via-[#000080] to-indigo-900 p-6 md:p-8 text-white shadow-xl">
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-orange-300 text-xs font-black uppercase tracking-widest">
              <Sparkles className="h-4 w-4" />
              <span>Admin &amp; Super Admin Portal</span>
            </div>
            <h1 className="text-2xl md:text-3xl font-black tracking-tight">MCQ Marks Entry (25 / 40 Marks)</h1>
            <p className="text-blue-100/80 text-xs md:text-sm max-w-2xl">
              Enter MCQ scores per speciality (no negative marking): <strong>IOL &amp; Phaco Refractive (/25)</strong>; <strong>VR &amp; MR (/40)</strong>; <strong>Cornea, Glaucoma, Pediatric &amp; Oculoplasty</strong> split into <strong>25 Common + 15 Speciality</strong>.
            </p>
          </div>
        </div>
      </div>

      {candsLoading || specsLoading ? (
        <div className="flex items-center justify-center py-20 gap-3 text-slate-400">
          <Loader2 className="h-6 w-6 animate-spin text-orange-500" />
          <span className="text-sm font-bold">Loading applicants &amp; specialities...</span>
        </div>
      ) : (
        <McqMarksTab toast={toast} qc={qc} candidates={candidates} specialities={specialities} />
      )}
    </div>
  );
}
