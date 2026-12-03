import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { useProgram } from "../contexts/ProgramContext";
import { useToast } from "../hooks/use-toast";
import { MarksBreakdownTab } from "../components/MarksBreakdownTab";
import { Award, Loader2 } from "lucide-react";

export default function MarksPage() {
  const { toast } = useToast();
  const { activeProgramId } = useProgram();

  const { data: candidates = [], isLoading: candsLoading } = useQuery<any[]>({
    queryKey: ["candidates", activeProgramId],
    queryFn: () => api.get<any[]>(activeProgramId ? `/candidates?programId=${activeProgramId}` : "/candidates"),
  });

  const { data: specialities = [] } = useQuery<{ id: number; name: string; code: string }[]>({
    queryKey: ["specialities", activeProgramId],
    queryFn: () => api.get<{ id: number; name: string; code: string }[]>(
      activeProgramId ? `/specialities?programId=${activeProgramId}` : "/specialities"
    ),
  });

  const { data: scores = [], isLoading: scoresLoading } = useQuery<any[]>({
    queryKey: ["interview-scores"],
    queryFn: () => api.get<any[]>("/interviews/scores"),
  });

  const { data: panels = [] } = useQuery<any[]>({
    queryKey: ["panels"],
    queryFn: () => api.get<any[]>("/panels"),
  });

  return (
    <div className="min-h-screen bg-[#fafafa] dark:bg-black p-4 md:p-8 space-y-6 animate-in fade-in duration-500">
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-slate-900 via-[#0a1b33] to-orange-900 p-6 md:p-8 text-white shadow-xl">
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-orange-300 text-xs font-black uppercase tracking-widest">
              <Award className="h-4 w-4" />
              <span>Speciality-Wise Score Ledger</span>
            </div>
            <h1 className="text-2xl md:text-3xl font-black tracking-tight">Marks</h1>
            <p className="text-slate-200/80 text-xs md:text-sm max-w-2xl">
              Complete speciality-wise breakdown displaying Applied Speciality, MCQ (40), Viva (50), Mind Matters (10), and Total (100) in separate columns.
            </p>
          </div>
        </div>
      </div>

      {candsLoading || scoresLoading ? (
        <div className="flex items-center justify-center py-20 gap-3 text-slate-400">
          <Loader2 className="h-6 w-6 animate-spin text-orange-500" />
          <span className="text-sm font-bold">Loading speciality marks register...</span>
        </div>
      ) : (
        <MarksBreakdownTab
          toast={toast}
          candidates={candidates}
          specialities={specialities}
          scores={scores}
          panels={panels}
        />
      )}
    </div>
  );
}
