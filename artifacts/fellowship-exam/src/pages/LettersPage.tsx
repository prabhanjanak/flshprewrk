import { useState, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { useToast } from "../hooks/use-toast";
import {
  Download,
  Mail,
  Send,
  Sparkles,
  Search,
  Building2,
  GraduationCap,
  Calendar,
  Clock,
  MapPin,
  Eye,
  IndianRupee,
  Loader2,
  RefreshCw,
  Award,
  Users,
  Edit3,
  CheckCircle2,
  FileCheck,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "../components/ui/card";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Badge } from "../components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import sefLogoUrl from "/assets/sankara_eye_foundation_logo.png";
import savLogoUrl from "/assets/sankara_academy_vision_logo.png";

function getFellowshipDurationMonths(specialization?: string | null): number {
  const s = (specialization || "").toLowerCase().trim();
  if (s.includes("iol") || s.includes("cataract")) return 18;
  if (s.includes("medical retina") || (s.includes("retina") && (s.includes("mr") || s.includes("medical")))) return 18;
  return 24;
}

interface Candidate {
  id: number;
  candidateCode: string;
  fullName: string;
  email: string;
  phone: string | null;
  status: string;
  unitId: number | null;
  unitName?: string | null;
  unitCmoName?: string | null;
  address: string | null;
  dateOfBirth: string | null;
  specialization?: string | null;
  specializations?: string[];
  reviewNotes?: string | null;
  offerSent?: boolean;
}

interface Unit {
  id: number;
  name: string;
  code?: string;
  city?: string | null;
  cmoName?: string | null;
}

interface SpecialityOption {
  id: number;
  name: string;
  code: string;
}

interface OfferDraft {
  candidateName: string;
  candidateCode: string;
  address: string;
  unitId: number;
  unitName: string;
  cmoName: string;
  specialization: string;
  stipend: string;
  duration: number;
  effectiveDate: string;
  interviewDate: string;
  inductionDate: string;
}

interface SeatMatrixData {
  units: string[];
  rows: Array<{
    speciality: string;
    seats: Record<string, { total: number; allocated: number }>;
    total: number;
    totalAllocated: number;
  }>;
}

const FALLBACK_SPECIALTIES = [
  "Cornea",
  "Glaucoma",
  "IOL Fellowship",
  "Medical Retina",
  "Oculoplasty",
  "Pediatric Ophthalmology",
  "Phaco Refractive",
  "Vitreo Retina",
];

function resolveCmoFromUnit(_unitName?: string | null, dbCmoName?: string | null): string {
  if (dbCmoName && dbCmoName.trim()) return dbCmoName.trim();
  return "Chief Medical Officer";
}

function formatStipendWordsClient(rawStipend: string): string {
  const num = Number(String(rawStipend).replace(/[^0-9]/g, ""));
  if (!Number.isFinite(num) || num <= 0) return "Rupees Zero Only";
  const a = [
    "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
    "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"
  ];
  const b = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  const inWords = (n: number): string => {
    if (n < 20) return a[n];
    if (n < 100) return b[Math.floor(n / 10)] + (n % 10 ? " " + a[n % 10] : "");
    if (n < 1000) return a[Math.floor(n / 100)] + " Hundred" + (n % 100 ? " and " + inWords(n % 100) : "");
    if (n < 100000) return inWords(Math.floor(n / 1000)) + " Thousand" + (n % 1000 ? " " + inWords(n % 1000) : "");
    if (n < 10000000) return inWords(Math.floor(n / 100000)) + " Lakh" + (n % 100000 ? " " + inWords(n % 100000) : "");
    return inWords(Math.floor(n / 10000000)) + " Crore" + (n % 10000000 ? " " + inWords(n % 10000000) : "");
  };
  return `Rupees ${inWords(Math.round(num)).trim()} Only`;
}

const DEFAULT_CANDIDATE: Candidate = {
  id: 0,
  candidateCode: "SAV-2027-001",
  fullName: "Tejaswini",
  email: "tejaswini@sankaraeye.com",
  phone: "+91 98765 43210",
  status: "approved",
  unitId: 1,
  address: "Sankara Eye Hospital Campus, Kundalahalli Gate, Bangalore – 560037",
  dateOfBirth: null,
  specialization: "Vitreo Retina",
};

function cleanDoctorName(rawName: string | null | undefined): string {
  if (!rawName) return "";
  return rawName.replace(/^(?:\s*(?:dr\.?|doctor)\s*)+/gi, "").trim();
}

export default function LettersPage() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [activeTab, setActiveTab] = useState<"call_letters" | "offer_letters">(() => {
    if (typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get("tab") === "offer_letters" || sp.get("candidateId")) return "offer_letters";
    }
    return "call_letters";
  });

  // Call letters search & filter
  const [searchTerm, setSearchTerm] = useState("");
  const [streamFilter, setStreamFilter] = useState<"all" | "retina" | "anterior">("all");

  // Offer letters search & post-exam status filter
  const [offerSearch, setOfferSearch] = useState("");
  const [offerStageFilter, setOfferStageFilter] = useState<"post_exam" | "allocated" | "all">("post_exam");

  // Customizer state
  const [selectedCandidateId, setSelectedCandidateId] = useState<number | null>(() => {
    if (typeof window !== "undefined") {
      const cid = Number(new URLSearchParams(window.location.search).get("candidateId") || 0);
      return cid > 0 ? cid : 0;
    }
    return 0;
  });
  const [customName, setCustomName] = useState<string>("Tejaswini");
  const [customCandidateCode, setCustomCandidateCode] = useState<string>("SAV-2027-001");
  const [customAddress, setCustomAddress] = useState<string>("Sankara Eye Hospital Campus, Kundalahalli Gate, Bangalore – 560037");
  const [customPhone, setCustomPhone] = useState<string>("+91 98765 43210");
  const [customEmail, setCustomEmail] = useState<string>("tejaswini@sankaraeye.com");
  const [customSpecialty, setCustomSpecialty] = useState<string>("Vitreo Retina");
  const [customUnitId, setCustomUnitId] = useState<number>(1);
  const [customUnitName, setCustomUnitName] = useState<string>("Bangalore");
  const [customCmo, setCustomCmo] = useState<string>("Chief Medical Officer");
  const [customStipend, setCustomStipend] = useState<string>("40000");
  const [customEffectiveDate, setCustomEffectiveDate] = useState<string>("11.01.2027, Monday");
  const [customDuration, setCustomDuration] = useState<number>(24);
  const [customInterviewDate, setCustomInterviewDate] = useState<string>("07.12.2026, Monday");
  const [customReportingTime, setCustomReportingTime] = useState<string>("8:00 AM Sharp");
  const [customVenue, setCustomVenue] = useState<string>(
    "Sankara Eye Hospital, Varthur Main Road, Kundalahalli Gate, Bengaluru – 560037"
  );
  const [customInductionDate, setCustomInductionDate] = useState<string>(
    "07.01.2027 & 08.01.2027 (Thursday & Friday) at Bengaluru"
  );
  const [candidateOfferOverrides, setCandidateOfferOverrides] = useState<Record<number, Partial<OfferDraft>>>({});
  const [sentOfferIds, setSentOfferIds] = useState<Set<number>>(new Set());

  // Loading states
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [sendingEmailId, setSendingEmailId] = useState<string | null>(null);

  // Fetch Candidates
  const { data: candidates = [], isLoading: loadingCandidates, refetch: refetchCandidates } = useQuery<Candidate[]>({
    queryKey: ["candidates"],
    queryFn: async () => {
      const res: any = await api.get("/candidates");
      return res || [];
    },
  });

  // Fetch Units (includes cmoName from DB)
  const { data: units = [] } = useQuery<Unit[]>({
    queryKey: ["units"],
    queryFn: async () => {
      const res: any = await api.get("/units");
      return res || [];
    },
  });

  // Fetch DB Specialities & live Seat Matrix
  const { data: dbSpecialities = [] } = useQuery<SpecialityOption[]>({
    queryKey: ["specialities"],
    queryFn: async () => {
      const res: any = await api.get("/specialities");
      return res || [];
    },
  });

  const { data: seatMatrix } = useQuery<SeatMatrixData>({
    queryKey: ["seat-matrix-letters"],
    queryFn: async () => {
      const res: any = await api.get("/seat-matrix");
      return res || { units: [], rows: [] };
    },
  });

  const matchedSeatMatrixUnit = (() => {
    const smUnits = seatMatrix?.units || [];
    const curNorm = customUnitName
      .replace(/^sankara\s+eye\s+hospital\s*[-–—,:]?\s*/i, "")
      .trim()
      .toLowerCase();
    return smUnits.find(
      (u) => u.toLowerCase() === curNorm || curNorm.includes(u.toLowerCase()) || u.toLowerCase().includes(curNorm)
    ) || null;
  })();

  const selectedUnitSeatSpecs = (seatMatrix?.rows || [])
    .map((row) => {
      const cell = matchedSeatMatrixUnit ? row.seats?.[matchedSeatMatrixUnit] : undefined;
      return {
        speciality: row.speciality,
        total: cell?.total ?? 0,
        allocated: cell?.allocated ?? 0,
      };
    })
    .filter((item) => item.total > 0);

  const specialtyOptions = Array.from(
    new Set([
      ...selectedUnitSeatSpecs.map((s) => s.speciality),
      ...dbSpecialities.map((s) => s.name),
      ...FALLBACK_SPECIALTIES,
    ])
  ).filter(Boolean);

  const isRetina = (c: Candidate) => {
    const spec = (c.specialization || c.specializations?.join(", ") || c.reviewNotes || "").toLowerCase();
    return spec.includes("retina") || spec.includes("vrs") || spec.includes("vitreo");
  };

  const getCandidateSpecialty = (c: Candidate) => {
    if (c.reviewNotes && c.reviewNotes.includes("Allocated to ")) {
      return c.reviewNotes.replace("Allocated to ", "").split(" [")[0].trim();
    }
    if (c.specializations && c.specializations.length > 0) {
      return c.specializations[0];
    }
    if (c.specialization) {
      try {
        const parsed = JSON.parse(c.specialization);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed[0];
      } catch {
        return c.specialization;
      }
    }
    return "Cataract & IOL";
  };

  const getMatchedUnitForCandidate = (cand: Candidate): { unitId: number; unitName: string; cmoName: string } => {
    const unitObj = cand.unitId ? units.find((u) => u.id === cand.unitId) : units[0];
    const uId = unitObj?.id ?? cand.unitId ?? 1;
    const uName = unitObj?.name || cand.unitName || "Bangalore";
    const cmo = resolveCmoFromUnit(uName, unitObj?.cmoName || cand.unitCmoName);
    return { unitId: uId, unitName: uName, cmoName: cmo };
  };

  const getEffectiveOfferDraft = (cand: Candidate): OfferDraft => {
    const isCustomMode = cand.id === 0;
    if (isCustomMode) {
      return {
        candidateName: customName || "Tejaswini",
        candidateCode: customCandidateCode || "SAV-2027-001",
        address: customAddress,
        unitId: customUnitId,
        unitName: customUnitName,
        cmoName: customCmo,
        specialization: customSpecialty,
        stipend: customStipend,
        duration: customDuration,
        effectiveDate: customEffectiveDate,
        interviewDate: customInterviewDate,
        inductionDate: customInductionDate,
      };
    }

    const baseSpec = getCandidateSpecialty(cand);
    const isRet = baseSpec.toLowerCase().includes("retina") || baseSpec.toLowerCase().includes("vitreo") || baseSpec.toLowerCase().includes("vrs");
    const unitInfo = getMatchedUnitForCandidate(cand);
    const saved = candidateOfferOverrides[cand.id] || {};
    const spec = saved.specialization ?? baseSpec;
    const uId = saved.unitId ?? unitInfo.unitId;
    const uObj = units.find((u) => u.id === uId);
    const uName = saved.unitName ?? uObj?.name ?? unitInfo.unitName;
    const cmoName = saved.cmoName ?? resolveCmoFromUnit(uName, uObj?.cmoName || (uId === cand.unitId ? cand.unitCmoName : null));

    return {
      candidateName: saved.candidateName ?? cleanDoctorName(cand.fullName),
      candidateCode: saved.candidateCode ?? (cand.candidateCode || "SAV-2027-001"),
      address: saved.address ?? (cand.address || "Sankara Eye Hospital Campus, Kundalahalli Gate, Bangalore – 560037"),
      unitId: uId,
      unitName: uName,
      cmoName,
      specialization: spec,
      stipend: saved.stipend ?? "40000",
      duration: saved.duration ?? getFellowshipDurationMonths(spec),
      effectiveDate: saved.effectiveDate ?? "11.01.2027, Monday",
      interviewDate: saved.interviewDate ?? (spec.toLowerCase().includes("retina") ? "07.12.2026, Monday" : "08.12.2026, Tuesday"),
      inductionDate: saved.inductionDate ?? "07.01.2027 & 08.01.2027 (Thursday & Friday) at Bengaluru",
    };
  };

  const patchActiveOfferDraft = (patch: Partial<OfferDraft>) => {
    if (selectedCandidateId && selectedCandidateId > 0) {
      setCandidateOfferOverrides((prev) => ({
        ...prev,
        [selectedCandidateId]: {
          ...(prev[selectedCandidateId] || {}),
          ...patch,
        },
      }));
    }
  };

  // Sync selected candidate when candidates or units finish loading
  useEffect(() => {
    if (candidates.length > 0 && selectedCandidateId && selectedCandidateId > 0) {
      const found = candidates.find((c) => c.id === selectedCandidateId);
      if (found) handleSelectCandidate(found);
    }
  }, [candidates.length, units.length]);

  const handleSelectCandidate = (cand: Candidate) => {
    setSelectedCandidateId(cand.id);
    const draft = getEffectiveOfferDraft(cand);
    setCustomCandidateCode(draft.candidateCode);
    setCustomName(draft.candidateName);
    setCustomAddress(draft.address);
    setCustomPhone(cand.phone || "");
    setCustomEmail(cand.email || "");
    setCustomSpecialty(draft.specialization);
    setCustomDuration(draft.duration);
    setCustomInterviewDate(draft.interviewDate);
    setCustomInductionDate(draft.inductionDate);
    setCustomEffectiveDate(draft.effectiveDate);
    setCustomUnitId(draft.unitId);
    setCustomUnitName(draft.unitName);
    setCustomCmo(draft.cmoName);
    setCustomStipend(draft.stipend);
  };

  const handleUnitChange = (uId: number) => {
    const unitObj = units.find((u) => u.id === uId);
    const uName = unitObj?.name || "Bangalore";
    const matchedCmo = resolveCmoFromUnit(uName, unitObj?.cmoName);
    setCustomUnitId(uId);
    setCustomUnitName(uName);
    setCustomCmo(matchedCmo);
    patchActiveOfferDraft({ unitId: uId, unitName: uName, cmoName: matchedCmo });
  };

  const filteredCandidates = candidates.filter((c) => {
    const matchesSearch =
      c.fullName.toLowerCase().includes(searchTerm.toLowerCase()) ||
      c.candidateCode.toLowerCase().includes(searchTerm.toLowerCase()) ||
      c.email.toLowerCase().includes(searchTerm.toLowerCase()) ||
      getCandidateSpecialty(c).toLowerCase().includes(searchTerm.toLowerCase());

    if (!matchesSearch) return false;
    if (streamFilter === "retina") return isRetina(c);
    if (streamFilter === "anterior") return !isRetina(c);
    return true;
  });

  const retinaCount = candidates.filter((c) => isRetina(c)).length;
  const anteriorCount = candidates.filter((c) => !isRetina(c)).length;

  const activeCandidate = (selectedCandidateId && selectedCandidateId !== 0)
    ? (candidates.find((c) => c.id === selectedCandidateId) || DEFAULT_CANDIDATE)
    : DEFAULT_CANDIDATE;

  // Download Call Letter PDF Handler
  const handleDownloadCallLetter = async (candidate?: Candidate) => {
    const target = candidate || activeCandidate || DEFAULT_CANDIDATE;
    const targetId = target?.id ?? 0;

    const key = `call_${targetId}`;
    setDownloadingId(key);
    try {
      const token = localStorage.getItem("fellowship_token") || "";
      const isRet = target.specialization ? isRetina(target) : customSpecialty.toLowerCase().includes("retina");
      const docName = targetId === 0 ? customName : target.fullName;
      const code = targetId === 0 ? customCandidateCode : target.candidateCode;

      const queryParams = new URLSearchParams({
        token,
        candidateName: docName ? `Dr. ${cleanDoctorName(docName)}` : "Dr. Candidate",
        candidateCode: code || "SAV-2027-001",
        interviewDate: customInterviewDate,
        reportingTime: customReportingTime,
        venue: customVenue,
        specialization: customSpecialty || getCandidateSpecialty(target),
        email: target.email || customEmail,
        phone: target.phone || customPhone,
        address: target.address || customAddress,
      });

      const res = await fetch(`/api/candidates/${targetId}/call-letter-pdf?${queryParams.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "Failed to download Call Letter" }));
        throw new Error(err.error || "Failed to download Call Letter");
      }

      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `Interview_Call_Letter_${isRet ? "Retina" : "Anterior"}_${code || "SAV-2027-001"}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);

      toast({
        title: "Official Call Letter Downloaded",
        description: `Generated with official Sankara branding for Dr. ${cleanDoctorName(docName)}.`,
      });
    } catch (e: any) {
      toast({ title: "Download Failed", description: e.message, variant: "destructive" });
    } finally {
      setDownloadingId(null);
    }
  };

  // Send Call Letter Email Handler
  const handleSendCallLetter = async (candidate?: Candidate) => {
    const target = candidate || activeCandidate;
    if (!target || target.id === 0) {
      toast({
        title: "Registration Required",
        description: "Email dispatch requires a registered candidate with an email address.",
        variant: "destructive"
      });
      return;
    }

    const key = `send_call_${target.id}`;
    setSendingEmailId(key);
    try {
      const res: any = await api.post(`/candidates/${target.id}/send-call-letter`, {
        interviewDate: customInterviewDate,
        reportingTime: customReportingTime,
        venue: customVenue,
        specialization: customSpecialty,
      });

      if (res?.emailSent) {
        toast({
          title: "Call Letter Dispatched",
          description: `Official Call Letter with PDF sent to ${target.email} via SMTP.`,
        });
      } else {
        toast({
          title: "Call Letter PDF Ready",
          description: res?.message || "Call Letter generated. SMTP is not configured, so please download the PDF directly.",
        });
      }
      qc.invalidateQueries({ queryKey: ["candidates"] });
    } catch (e: any) {
      toast({ title: "Failed to Send Email", description: e.response?.data?.error || e.message, variant: "destructive" });
    } finally {
      setSendingEmailId(null);
    }
  };

  // Download Offer Letter PDF Handler (reads exact candidate draft so row actions never use stale React state)
  const handleDownloadOfferLetter = async (candidate?: Candidate) => {
    const target = candidate || activeCandidate || DEFAULT_CANDIDATE;
    const targetId = target?.id ?? 0;
    const draft = getEffectiveOfferDraft(target);

    const key = `offer_${targetId}`;
    setDownloadingId(key);
    try {
      const token = localStorage.getItem("fellowship_token") || "";
      const stipendNum = Number(String(draft.stipend).replace(/[^0-9]/g, "") || 40000);
      const docName = draft.candidateName || target.fullName;
      const code = draft.candidateCode || target.candidateCode || "SAV-2027-001";
      const specSlug = (draft.specialization || "Fellowship").replace(/[^a-zA-Z0-9]+/g, "_");

      const queryParams = new URLSearchParams({
        download: "1",
        candidateName: docName ? `Dr. ${cleanDoctorName(docName)}` : "Dr. Candidate",
        candidateCode: code,
        address: draft.address || target.address || "",
        specialization: draft.specialization,
        unitId: String(draft.unitId || ""),
        unitName: draft.unitName,
        cmoName: draft.cmoName,
        stipend: `Rs ${stipendNum.toLocaleString("en-IN")}`,
        duration: String(draft.duration),
        effectiveDate: draft.effectiveDate,
        interviewDate: draft.interviewDate,
        inductionDate: draft.inductionDate,
      });

      const res = await fetch(`/api/candidates/${targetId}/offer-letter-pdf?${queryParams.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "Failed to download Offer Letter" }));
        throw new Error(err.error || "Failed to download Offer Letter");
      }

      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `Fellowship_Offer_Letter_${code}_${specSlug}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);

      toast({
        title: "Official Offer Letter Downloaded",
        description: `Dr. ${cleanDoctorName(docName)} · ${draft.specialization} · ${draft.unitName} · CMO: ${draft.cmoName} · Stipend: ₹${stipendNum.toLocaleString("en-IN")}`,
      });
    } catch (e: any) {
      toast({ title: "Download Failed", description: e.message, variant: "destructive" });
    } finally {
      setDownloadingId(null);
    }
  };

  const handleDownloadBlankOfferTemplate = async () => {
    const key = "offer_blank_template";
    setDownloadingId(key);
    try {
      const token = localStorage.getItem("fellowship_token") || "";
      const res = await fetch(`/api/candidates/0/offer-letter-pdf?blank=1&download=1`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "Failed to download Blank Offer Letter Template" }));
        throw new Error(err.error || "Failed to download Blank Offer Letter Template");
      }
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "Fellowship_Offer_Letter_Blank_Template.pdf";
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      toast({
        title: "Blank Offer Template Downloaded",
        description: "2-page printable blank Fellowship Offer Letter template with signature space downloaded.",
      });
    } catch (e: any) {
      toast({ title: "Download Failed", description: e.message, variant: "destructive" });
    } finally {
      setDownloadingId(null);
    }
  };

  // Send Offer Letter Email Handler
  const handleSendOfferLetter = async (candidate?: Candidate) => {
    const target = candidate || activeCandidate;
    if (!target || target.id === 0) {
      toast({
        title: "Select a Registered Candidate",
        description: "Email dispatch requires a candidate from the directory with an email address.",
        variant: "destructive",
      });
      return;
    }

    const draft = getEffectiveOfferDraft(target);
    const key = `send_offer_${target.id}`;
    setSendingEmailId(key);
    try {
      const stipendNum = Number(String(draft.stipend).replace(/[^0-9]/g, "") || 40000);

      const res: any = await api.post(`/candidates/${target.id}/send-offer-letter`, {
        candidateName: draft.candidateName || target.fullName,
        candidateCode: draft.candidateCode || target.candidateCode,
        address: draft.address || target.address || "",
        specialization: draft.specialization,
        unitId: draft.unitId,
        unitName: draft.unitName,
        cmoName: draft.cmoName,
        stipend: stipendNum,
        duration: draft.duration,
        interviewDate: draft.interviewDate,
        effectiveDate: draft.effectiveDate,
        inductionDate: draft.inductionDate,
      });

      if (res?.emailSent) {
        setSentOfferIds((prev) => new Set(prev).add(target.id));
        toast({
          title: "Offer Letter Sent via Email",
          description: `Emailed to ${target.email} (${draft.specialization} · ${draft.unitName} · ₹${stipendNum.toLocaleString("en-IN")}/mo).`,
        });
      } else {
        toast({
          title: "Email Delivery Pending / Failed",
          description: res?.message || "Offer Letter PDF generated, but SMTP could not deliver the email. Check Email Settings.",
          variant: "destructive",
        });
      }
      qc.invalidateQueries({ queryKey: ["candidates"] });
    } catch (e: any) {
      toast({ title: "Failed to Send Email", description: e.response?.data?.error || e.message, variant: "destructive" });
    } finally {
      setSendingEmailId(null);
    }
  };

  const filteredOfferCandidates = candidates.filter((c) => {
    if (offerStageFilter === "allocated" && c.status !== "allocated") return false;
    if (offerStageFilter === "post_exam" && c.status !== "allocated" && c.status !== "interview_completed") return false;
    const q = offerSearch.trim().toLowerCase();
    if (!q) return true;
    const draft = getEffectiveOfferDraft(c);
    return (
      c.fullName.toLowerCase().includes(q) ||
      c.candidateCode.toLowerCase().includes(q) ||
      c.email.toLowerCase().includes(q) ||
      draft.unitName.toLowerCase().includes(q) ||
      draft.specialization.toLowerCase().includes(q)
    );
  });
  const allocatedCount = candidates.filter((c) => c.status === "allocated").length;
  const postExamCount = candidates.filter((c) => c.status === "allocated" || c.status === "interview_completed").length;

  return (
    <div className="p-6 lg:p-10 space-y-8 max-w-7xl mx-auto">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-blue-50 border border-blue-200 text-[#0b4a8f] text-[10px] font-black uppercase tracking-widest mb-2">
            <Award className="w-3.5 h-3.5" />
            Admissions & Communications Center
          </div>
          <h1 className="text-2xl lg:text-3xl font-black text-slate-900 tracking-tight">
            Official Letters & Communications Hub
          </h1>
          <p className="text-xs lg:text-sm text-slate-500 font-medium mt-1">
            Generate and dispatch official <strong>Interview Call Letters</strong> and{" "}
            <strong>Fellowship Offer Letters</strong> featuring authentic institutional logos & headers.
          </p>
        </div>

        <Button
          variant="outline"
          onClick={() => refetchCandidates()}
          className="rounded-xl border-slate-200 text-xs font-bold self-start sm:self-auto gap-2"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh Records
        </Button>
      </div>

      {/* KPI Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <Card className="rounded-2xl border-slate-200/80 bg-white shadow-sm p-4">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">Total Doctors</span>
            <Users className="w-4 h-4 text-slate-400" />
          </div>
          <p className="text-2xl font-black text-slate-900 mt-2">{candidates.length}</p>
          <span className="text-[10px] text-slate-500 font-medium">Eligible candidates</span>
        </Card>

        <Card className="rounded-2xl border-purple-100 bg-purple-50/40 shadow-sm p-4">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-black uppercase tracking-widest text-purple-600">Retina Stream</span>
            <Eye className="w-4 h-4 text-purple-600" />
          </div>
          <p className="text-2xl font-black text-purple-900 mt-2">{retinaCount}</p>
          <span className="text-[10px] text-purple-700 font-semibold">07.12.2026, Monday (8:00 AM)</span>
        </Card>

        <Card className="rounded-2xl border-blue-100 bg-blue-50/40 shadow-sm p-4">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-black uppercase tracking-widest text-blue-600">Anterior Stream</span>
            <GraduationCap className="w-4 h-4 text-blue-600" />
          </div>
          <p className="text-2xl font-black text-blue-900 mt-2">{anteriorCount}</p>
          <span className="text-[10px] text-blue-700 font-semibold">08.12.2026, Tuesday (8:00 AM)</span>
        </Card>

        <Card className="rounded-2xl border-emerald-100 bg-emerald-50/40 shadow-sm p-4">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-black uppercase tracking-widest text-emerald-600">SEF Hospital Units</span>
            <Building2 className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="text-2xl font-black text-emerald-900 mt-2">{units.length || 13}</p>
          <span className="text-[10px] text-emerald-700 font-semibold">All India Centers</span>
        </Card>
      </div>

      {/* Main Tabs Navigation */}
      <Tabs value={activeTab} onValueChange={(v: any) => setActiveTab(v)} className="space-y-6">
        <TabsList className="grid grid-cols-2 max-w-md h-12 p-1 bg-slate-100/80 rounded-2xl border border-slate-200">
          <TabsTrigger
            value="call_letters"
            className="rounded-xl font-bold text-xs data-[state=active]:bg-[#0b4a8f] data-[state=active]:text-white transition-all flex items-center justify-center gap-2"
          >
            <Calendar className="w-4 h-4" />
            Interview Call Letters
          </TabsTrigger>
          <TabsTrigger
            value="offer_letters"
            className="rounded-xl font-bold text-xs data-[state=active]:bg-[#0b4a8f] data-[state=active]:text-white transition-all flex items-center justify-center gap-2"
          >
            <Award className="w-4 h-4" />
            Fellowship Offer Letters
          </TabsTrigger>
        </TabsList>

        {/* ═══════════════════ SUB-PANEL 1: INTERVIEW CALL LETTERS ═══════════════════ */}
        <TabsContent value="call_letters" className="space-y-6">
          {/* Stream Schedule Legend Banner */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="p-4 rounded-2xl bg-purple-50/80 border border-purple-200/80 flex items-start gap-3.5">
              <div className="p-2.5 rounded-xl bg-purple-600 text-white shrink-0 shadow-sm">
                <Eye className="w-5 h-5" />
              </div>
              <div className="space-y-1 text-xs">
                <span className="font-black text-purple-950 block text-sm">Retina Fellowship Interviews</span>
                <p className="text-purple-900 font-semibold flex items-center gap-2">
                  <Calendar className="w-3.5 h-3.5 text-purple-700" />
                  <strong>Date:</strong> 07.12.2026, Monday · 8:00 AM Sharp
                </p>
                <p className="text-purple-800 text-[11px]">
                  <strong>Streams:</strong> Vitreo Retina (24 Months) & Medical Retina (18 Months)
                </p>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-blue-50/80 border border-blue-200/80 flex items-start gap-3.5">
              <div className="p-2.5 rounded-xl bg-[#0b4a8f] text-white shrink-0 shadow-sm">
                <GraduationCap className="w-5 h-5" />
              </div>
              <div className="space-y-1 text-xs">
                <span className="font-black text-blue-950 block text-sm">Anterior Segment & Subspecialties</span>
                <p className="text-blue-900 font-semibold flex items-center gap-2">
                  <Calendar className="w-3.5 h-3.5 text-blue-700" />
                  <strong>Date:</strong> 08.12.2026, Tuesday · 8:00 AM Sharp
                </p>
                <p className="text-blue-800 text-[11px]">
                  <strong>Streams:</strong> Cornea, Glaucoma, Cataract/IOL, Paediatrics, Refractive, Oculoplasty
                </p>
              </div>
            </div>
          </div>

          {/* ══════════════ ON-DEMAND CALL LETTER GENERATOR CARD ══════════════ */}
          <Card className="rounded-2xl border-2 border-purple-200/80 bg-white shadow-md overflow-hidden">
            <CardHeader className="pb-4 bg-gradient-to-r from-purple-50/70 via-slate-50 to-white border-b border-purple-100">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <CardTitle className="text-lg font-black text-slate-900 flex items-center gap-2">
                    <Calendar className="w-5 h-5 text-purple-700" />
                    Interactive Interview Call Letter Generator & Customizer
                  </CardTitle>
                  <CardDescription className="text-xs text-slate-500 font-medium mt-0.5">
                    Generate official institutional <strong>Interview Call Letters</strong> with Sankara Academy of Vision branding, interview schedule, reporting instructions, and venue details.
                  </CardDescription>
                </div>

                <Badge className="bg-purple-700 text-white font-black text-[10px] uppercase tracking-wider px-3 py-1.5 self-start sm:self-auto shadow-sm">
                  Official Hall Ticket / Call Letter
                </Badge>
              </div>
            </CardHeader>

            <CardContent className="p-6 space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {/* 1. Candidate Selection (or On-Demand Test Doctor) */}
                <div className="space-y-1.5">
                  <Label className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                    Candidate / Target Mode *
                  </Label>
                  <select
                    value={selectedCandidateId || 0}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (val === 0) {
                        setSelectedCandidateId(0);
                        setCustomName("Tejaswini");
                        setCustomCandidateCode("SAV-2027-001");
                        setCustomSpecialty("Vitreo Retina");
                        setCustomDuration(24);
                        setCustomInterviewDate("07.12.2026, Monday");
                      } else {
                        const c = candidates.find((x) => x.id === val);
                        if (c) handleSelectCandidate(c);
                      }
                    }}
                    className="w-full h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-900 shadow-sm"
                  >
                    <option value={0}>✨ On-Demand / Custom Doctor (Dr. {cleanDoctorName(customName) || "Tejaswini"})</option>
                    {candidates.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.fullName} ({c.candidateCode})
                      </option>
                    ))}
                  </select>
                </div>

                {/* 2. Doctor Name */}
                <div className="space-y-1.5">
                  <Label className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                    Doctor Full Name *
                  </Label>
                  <Input
                    value={customName}
                    onChange={(e) => {
                      const clean = e.target.value.replace(/^(?:\s*(?:dr\.?|doctor)\s*)+/gi, "");
                      setCustomName(clean);
                    }}
                    placeholder="e.g. Tejaswini"
                    className="rounded-xl border-slate-200 text-xs font-bold h-10"
                  />
                  <span className="text-[10px] text-slate-400 font-medium block">
                    In Call Letter: <strong>Dr. {cleanDoctorName(customName || activeCandidate?.fullName)}</strong>
                  </span>
                </div>

                {/* 3. Subspecialty */}
                <div className="space-y-1.5">
                  <Label className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                    Interview Subspecialty *
                  </Label>
                  <select
                    value={customSpecialty}
                    onChange={(e) => {
                      const val = e.target.value;
                      setCustomSpecialty(val);
                      const isRet = val.toLowerCase().includes("retina");
                      setCustomDuration(getFellowshipDurationMonths(val));
                      setCustomInterviewDate(isRet ? "07.12.2026, Monday" : "08.12.2026, Tuesday");
                    }}
                    className="w-full h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-900 shadow-sm"
                  >
                    <option value="Vitreo Retina">Vitreo Retina (Retina Stream)</option>
                    <option value="Medical Retina">Medical Retina (Retina Stream)</option>
                    <option value="Cataract & IOL">Cataract & IOL (Anterior Stream)</option>
                    <option value="Cornea & External Eye Diseases">Cornea & External Eye (Anterior Stream)</option>
                    <option value="Glaucoma">Glaucoma (Anterior Stream)</option>
                    <option value="Pediatric Ophthalmology & Strabismus">Pediatric Ophthalmology (Anterior Stream)</option>
                    <option value="Orbit & Oculoplasty">Orbit & Oculoplasty (Anterior Stream)</option>
                    <option value="Phaco Refractive">Phaco Refractive (Anterior Stream)</option>
                    <option value="Comprehensive Ophthalmology">Comprehensive (Anterior Stream)</option>
                  </select>
                </div>

                {/* 5. Interview Date */}
                <div className="space-y-1.5">
                  <Label className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                    Interview Date *
                  </Label>
                  <select
                    value={customInterviewDate}
                    onChange={(e) => setCustomInterviewDate(e.target.value)}
                    className="w-full h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-900 shadow-sm"
                  >
                    <option value="07.12.2026, Monday">07.12.2026, Monday (7th Dec — Retina)</option>
                    <option value="08.12.2026, Tuesday">08.12.2026, Tuesday (8th Dec — Anterior)</option>
                    {customInterviewDate !== "07.12.2026, Monday" && customInterviewDate !== "08.12.2026, Tuesday" && (
                      <option value={customInterviewDate}>{customInterviewDate}</option>
                    )}
                  </select>
                </div>

                {/* 6. Reporting Time */}
                <div className="space-y-1.5">
                  <Label className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                    Reporting Time *
                  </Label>
                  <Input
                    value={customReportingTime}
                    onChange={(e) => setCustomReportingTime(e.target.value)}
                    placeholder="e.g. 8:00 AM Sharp"
                    className="rounded-xl border-slate-200 text-xs font-medium h-10"
                  />
                </div>

                {/* 7. Interview Venue */}
                <div className="sm:col-span-2 space-y-1.5">
                  <Label className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                    Interview Venue *
                  </Label>
                  <Input
                    value={customVenue}
                    onChange={(e) => setCustomVenue(e.target.value)}
                    placeholder="Venue Address"
                    className="rounded-xl border-slate-200 text-xs font-medium h-10"
                  />
                </div>
              </div>

              {/* Call Letter Action Strip */}
              <div className="p-4 rounded-xl bg-purple-50/70 border border-purple-200 flex flex-col sm:flex-row items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 rounded-xl bg-purple-600 text-white shrink-0 shadow-xs">
                    <Sparkles className="w-5 h-5" />
                  </div>
                  <div className="text-xs">
                    <p className="font-black text-purple-950">
                      Ready to generate Call Letter for Dr. {cleanDoctorName(customName || "Tejaswini")}
                    </p>
                    <p className="text-purple-800 font-medium">
                      Stream: <strong>{customSpecialty.toLowerCase().includes("retina") ? "Retina Stream (07.12.2026, Monday)" : "Anterior Stream (08.12.2026, Tuesday)"}</strong>
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <Button
                    onClick={() => handleDownloadCallLetter()}
                    disabled={downloadingId === `call_${activeCandidate?.id || 0}`}
                    className="bg-purple-700 hover:bg-purple-800 text-white font-bold text-xs h-10 px-5 rounded-xl shadow-sm cursor-pointer w-full sm:w-auto gap-2"
                  >
                    {downloadingId === `call_${activeCandidate?.id || 0}` ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Download className="w-4 h-4" />
                    )}
                    Download Official Call Letter PDF
                  </Button>
                </div>
              </div>

              {/* Live Visual Call Letter Mockup Box (With Real Header Logos) */}
              <div className="p-6 rounded-2xl bg-slate-50 border-2 border-slate-200/80 space-y-4">
                <div className="flex items-center justify-between pb-3 border-b border-slate-200">
                  <span className="text-xs font-black text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                    <FileCheck className="w-4 h-4 text-[#0b4a8f]" />
                    Official Call Letter Layout Preview
                  </span>
                  <span className="text-[10px] text-slate-500 font-medium">Standard A4 Document Preview</span>
                </div>

                {/* Document Paper Mockup */}
                <div className="bg-white p-6 md:p-8 rounded-xl border border-slate-200 shadow-sm space-y-4 max-w-3xl mx-auto font-sans text-slate-800 text-xs">
                  {/* Logos Header Bar */}
                  <div className="flex items-center justify-between border-b-2 border-[#0b4a8f] pb-3">
                    <img src={sefLogoUrl} alt="Sankara Eye Foundation" className="h-10 object-contain" />
                    <div className="text-center px-4">
                      <h2 className="text-sm font-black text-[#0b4a8f] tracking-wide uppercase">
                        Sankara Academy of Vision
                      </h2>
                      <p className="text-[9px] text-slate-600">
                        Educational unit of Sankara Eye Foundation, India · Sri Kanchi Kamakoti Medical Trust
                      </p>
                      <p className="text-[8px] text-slate-400">
                        www.sankaraeye.com · radhika@sankaraeye.com
                      </p>
                    </div>
                    <img src={savLogoUrl} alt="Academy of Vision" className="h-12 object-contain" />
                  </div>

                  {/* Title Banner */}
                  <div className="bg-[#0b4a8f] text-white text-center py-2 px-3 rounded-md font-bold text-xs uppercase tracking-wide">
                    {customSpecialty.toLowerCase().includes("retina")
                      ? "FELLOWSHIP INTERVIEW CALL LETTER — VITREO RETINA (VR) & MEDICAL RETINA (MR)"
                      : "FELLOWSHIP INTERVIEW CALL LETTER — ANTERIOR SEGMENT & SUBSPECIALTIES"}
                  </div>

                  {/* Candidate Greeting Box */}
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
                    <p className="font-bold text-sm text-[#0b4a8f]">
                      Dear Dr. {cleanDoctorName(customName || activeCandidate?.fullName || "Tejaswini")},
                    </p>
                    <p className="text-[11px] text-slate-600 font-medium">
                      Subspecialty Stream: <strong className="text-slate-900">{customSpecialty}</strong> &bull; Email: <strong className="text-slate-900">{activeCandidate?.email || customEmail}</strong>
                    </p>
                  </div>

                  {/* Intro text */}
                  <div className="space-y-2 text-[11px] text-slate-700 leading-relaxed">
                    <p>
                      Thank you for your interest in the Fellowship programme at Sankara Eye Foundation, India (www.sankaraeye.com).
                    </p>
                    <p>
                      Sankara Eye Foundation is a group of 14 units across the country with a medical and support team of 3000, performing over 3 Lakh vision restoring surgeries every year, with over 3 Million Free surgeries till date. Training at Sankara is coordinated by the Sankara Academy of Vision with state of the art diagnostic and surgical facilities.
                    </p>
                  </div>

                  {/* Subspecialty Phase Structure Table */}
                  <div className="rounded-xl border border-slate-200 overflow-hidden shadow-xs">
                    <div className="bg-slate-100 px-3 py-1.5 border-b border-slate-200 font-bold text-[11px] text-[#0b4a8f] uppercase tracking-wider">
                      Subspecialty Training Structure & Timeline
                    </div>
                    <table className="w-full text-left text-[11px]">
                      <thead>
                        <tr className="bg-slate-50 text-[10px] font-black text-slate-600 uppercase border-b border-slate-200">
                          <th className="py-1.5 px-3">Subspecialty</th>
                          <th className="py-1.5 px-3">Phase#1 (IOL) Duration</th>
                          <th className="py-1.5 px-3">Phase#2 Speciality</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        <tr className="bg-white"><td className="py-1 px-3 font-semibold">Cataract & IOL</td><td className="py-1 px-3">18 Months</td><td className="py-1 px-3 text-slate-400">Not applicable</td></tr>
                        <tr className="bg-slate-50/50"><td className="py-1 px-3 font-semibold">Medical Retina*</td><td className="py-1 px-3">18 months</td><td className="py-1 px-3 text-slate-400">Not applicable</td></tr>
                        <tr className="bg-white"><td className="py-1 px-3 font-semibold">Vitreo Retina</td><td className="py-1 px-3 text-slate-400">Not applicable</td><td className="py-1 px-3 font-bold text-[#0b4a8f]">24 months</td></tr>
                        <tr className="bg-slate-50/50"><td className="py-1 px-3 font-semibold">Glaucoma</td><td className="py-1 px-3">6 months</td><td className="py-1 px-3 font-bold text-[#0b4a8f]">18 months</td></tr>
                        <tr className="bg-white"><td className="py-1 px-3 font-semibold">Pediatric Ophthalmology & Strabismus</td><td className="py-1 px-3">6 months</td><td className="py-1 px-3 font-bold text-[#0b4a8f]">18 months</td></tr>
                        <tr className="bg-slate-50/50"><td className="py-1 px-3 font-semibold">Cornea</td><td className="py-1 px-3">6 months</td><td className="py-1 px-3 font-bold text-[#0b4a8f]">18 months</td></tr>
                        <tr className="bg-white"><td className="py-1 px-3 font-semibold">Phaco Refractive</td><td className="py-1 px-3">6 months</td><td className="py-1 px-3 font-bold text-[#0b4a8f]">18 months</td></tr>
                        <tr className="bg-slate-50/50"><td className="py-1 px-3 font-semibold">Oculoplasty</td><td className="py-1 px-3">6 months</td><td className="py-1 px-3 font-bold text-[#0b4a8f]">18 months</td></tr>
                      </tbody>
                    </table>
                  </div>

                  {/* Selection Assessment & Interview Schedule Card */}
                  <div className="rounded-xl border-2 border-[#0b4a8f] overflow-hidden bg-slate-50/60 shadow-xs">
                    <div className="bg-[#0b4a8f] text-white px-3 py-1.5 font-bold text-xs uppercase tracking-wider flex items-center justify-between">
                      <span>Candidate Designated Selection & Interview Schedule</span>
                      <span className="text-[10px] text-blue-200">Mandatory In-Person Presence</span>
                    </div>
                    <div className="p-3 space-y-2 text-xs">
                      <div className="flex items-center gap-3">
                        <span className="font-bold text-slate-500 w-28 uppercase text-[10px]">Date & Day:</span>
                        <span className="font-black text-sm text-[#0b4a8f]">{customInterviewDate}</span>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="font-bold text-slate-500 w-28 uppercase text-[10px]">Reporting Time:</span>
                        <span className="font-bold text-slate-900">{customReportingTime}</span>
                      </div>
                      <div className="flex items-start gap-3">
                        <span className="font-bold text-slate-500 w-28 uppercase text-[10px] shrink-0">Venue Address:</span>
                        <span className="font-medium text-slate-800">{customVenue}</span>
                      </div>
                    </div>
                  </div>

                  {/* Official Entrance, Selection, Induction & Joining Schedule Table */}
                  <div className="rounded-xl border border-slate-200 overflow-hidden shadow-xs">
                    <div className="bg-[#062b54] text-white px-3 py-1.5 font-bold text-xs uppercase tracking-wider flex items-center justify-between">
                      <span>Official Fellowship Entrance, Induction & Joining Schedule</span>
                      <span className="text-[10px] text-blue-200">Official SAV Calendar</span>
                    </div>
                    <table className="w-full text-left text-[11px]">
                      <thead>
                        <tr className="bg-slate-100 text-[10px] font-black text-slate-700 uppercase border-b border-slate-200">
                          <th className="py-2 px-3">Dates</th>
                          <th className="py-2 px-3">Event</th>
                          <th className="py-2 px-3">Location</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        <tr className={customSpecialty.toLowerCase().includes("retina") ? "bg-purple-50/80 font-bold" : "bg-white"}>
                          <td className="py-2 px-3 text-[#0b4a8f]">07.12.2026, Monday</td>
                          <td className="py-2 px-3">Retina Fellowship entrance & selection</td>
                          <td className="py-2 px-3">Bengaluru</td>
                        </tr>
                        <tr className={!customSpecialty.toLowerCase().includes("retina") ? "bg-blue-50/80 font-bold" : "bg-slate-50/50"}>
                          <td className="py-2 px-3 text-[#0b4a8f]">08.12.2026, Tuesday</td>
                          <td className="py-2 px-3">Anterior Segment Fellowship entrance & selection</td>
                          <td className="py-2 px-3">Bengaluru</td>
                        </tr>
                        <tr className="bg-white">
                          <td className="py-2 px-3 text-[#0b4a8f]">07.01.2027 & 08.01.2027, Thursday & Friday</td>
                          <td className="py-2 px-3">Induction new fellows</td>
                          <td className="py-2 px-3">Bengaluru</td>
                        </tr>
                        <tr className="bg-slate-50/50">
                          <td className="py-2 px-3 text-[#0b4a8f]">11.01.2027, Monday</td>
                          <td className="py-2 px-3">New Fellows Reporting</td>
                          <td className="py-2 px-3">Units</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  {/* Key Updates */}
                  <div className="space-y-1 text-[11px] text-slate-700">
                    <p className="font-bold text-xs text-[#0b4a8f] uppercase tracking-wide">
                      Key Updates & Mandatory Regulations
                    </p>
                    <ol className="list-decimal pl-5 space-y-1 text-slate-600">
                      <li>PG (MS/MD/DNB) results must be cleared prior to final fellowship admission.</li>
                      <li>Applicants under Government bond or Compulsory Rural Service must submit 'No Objection Certificate' (NOC).</li>
                      <li>Selected fellows must submit State Medical Council NOC within 3 days of accepting the offer.</li>
                      <li>Mandatory 2-day induction program scheduled at Bengaluru on 07.01.2027 & 08.01.2027 (Thursday & Friday).</li>
                      <li>Unit reporting scheduled for 11.01.2027 (Monday) with applicable monthly stipend.</li>
                    </ol>
                  </div>

                  {/* Coordinator Clarification banner */}
                  <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-300 text-center font-bold text-xs text-amber-900">
                    For clarifications contact Radhika (Course Coordinator) on 9666677505.
                  </div>

                  {/* Document Footer */}
                  <div className="pt-3 border-t border-slate-200 flex items-center justify-between text-[10px] text-slate-400">
                    <span>Sankara Academy of Vision · Educational unit of Sankara Eye Foundation, India</span>
                    <span>Official Institutional Document</span>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Search & Filter Toolbar */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 p-4 bg-white rounded-2xl border border-slate-200 shadow-sm">
            <div className="relative w-full sm:w-80">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <Input
                placeholder="Search doctor name, reg code, or specialty..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pl-9 rounded-xl border-slate-200 text-xs font-medium"
              />
            </div>

            <div className="flex items-center gap-2 w-full sm:w-auto">
              <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 mr-1">Stream Filter:</span>
              <Button
                size="sm"
                variant={streamFilter === "all" ? "default" : "outline"}
                onClick={() => setStreamFilter("all")}
                className={`rounded-xl text-xs font-bold ${streamFilter === "all" ? "bg-slate-900 text-white" : ""}`}
              >
                All ({candidates.length})
              </Button>
              <Button
                size="sm"
                variant={streamFilter === "retina" ? "default" : "outline"}
                onClick={() => setStreamFilter("retina")}
                className={`rounded-xl text-xs font-bold ${
                  streamFilter === "retina" ? "bg-purple-700 text-white" : "text-purple-700"
                }`}
              >
                Retina ({retinaCount})
              </Button>
              <Button
                size="sm"
                variant={streamFilter === "anterior" ? "default" : "outline"}
                onClick={() => setStreamFilter("anterior")}
                className={`rounded-xl text-xs font-bold ${
                  streamFilter === "anterior" ? "bg-blue-700 text-white" : "text-blue-700"
                }`}
              >
                Anterior ({anteriorCount})
              </Button>
            </div>
          </div>

          {/* Candidates Call Letters Table */}
          <Card className="rounded-2xl border-slate-200/80 bg-white shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/75 text-[10px] font-black uppercase tracking-wider text-slate-500">
                    <th className="py-3.5 px-4">Doctor Profile</th>
                    <th className="py-3.5 px-4">Stream & Specialty</th>
                    <th className="py-3.5 px-4">Interview Schedule</th>
                    <th className="py-3.5 px-4">Status</th>
                    <th className="py-3.5 px-4 text-right">Official Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {loadingCandidates ? (
                    <tr>
                      <td colSpan={5} className="py-12 text-center text-slate-400">
                        <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2 text-[#0b4a8f]" />
                        Loading candidate records...
                      </td>
                    </tr>
                  ) : filteredCandidates.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-10 text-center">
                        <div className="max-w-md mx-auto space-y-3">
                          <div className="w-12 h-12 rounded-full bg-purple-50 border border-purple-200 flex items-center justify-center mx-auto text-purple-700">
                            <Calendar className="w-6 h-6" />
                          </div>
                          <div>
                            <p className="font-bold text-slate-800 text-sm">No registered candidate rows found.</p>
                            <p className="text-xs text-slate-500 mt-1">
                              Use the <strong>Interactive Generator above</strong> to customize dates, venues, or streams and download official Call Letters on-demand.
                            </p>
                          </div>
                          <Button
                            size="sm"
                            onClick={() => handleDownloadCallLetter()}
                            className="bg-purple-700 hover:bg-purple-800 text-white font-bold rounded-xl text-xs gap-1.5"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Download Dr. {cleanDoctorName(customName) || "Tejaswini"} Call Letter PDF
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    filteredCandidates.map((cand) => {
                      const retinaStream = isRetina(cand);
                      const specialty = getCandidateSpecialty(cand);
                      const isDownloading = downloadingId === `call_${cand.id}`;
                      const isSending = sendingEmailId === `send_call_${cand.id}`;

                      return (
                        <tr key={cand.id} className="hover:bg-slate-50/60 transition-colors">
                          <td className="py-3.5 px-4">
                            <div className="font-bold text-slate-900 text-sm">{cand.fullName}</div>
                            <div className="text-[11px] text-slate-500 font-mono flex items-center gap-2 mt-0.5">
                              <span className="font-bold text-[#0b4a8f]">{cand.candidateCode}</span>
                              <span>•</span>
                              <span>{cand.email}</span>
                            </div>
                          </td>

                          <td className="py-3.5 px-4">
                            <div className="font-bold text-slate-800">{specialty}</div>
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider mt-1 ${
                                retinaStream
                                  ? "bg-purple-100 text-purple-800 border border-purple-200"
                                  : "bg-blue-100 text-blue-800 border border-blue-200"
                              }`}
                            >
                              {retinaStream ? "🟣 Retina Stream (24 mo)" : "🔵 Anterior Stream (18-24 mo)"}
                            </span>
                          </td>

                          <td className="py-3.5 px-4">
                            <div className="font-black text-slate-900">
                              {retinaStream ? "07.12.2026, Monday" : "08.12.2026, Tuesday"}
                            </div>
                            <div className="text-[10px] text-slate-500 flex items-center gap-1 mt-0.5">
                              <Clock className="w-3 h-3 text-slate-400" />
                              <span>8:00 AM Sharp · Bengaluru Main Hospital</span>
                            </div>
                          </td>

                          <td className="py-3.5 px-4">
                            <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200 text-[10px] font-bold">
                              ✓ Approved
                            </Badge>
                          </td>

                          <td className="py-3.5 px-4 text-right">
                            <div className="flex items-center justify-end gap-2">
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={isDownloading}
                                onClick={() => handleDownloadCallLetter(cand)}
                                className="rounded-xl border-slate-200 text-slate-700 hover:bg-slate-100 hover:text-slate-900 text-xs font-bold h-8 px-3 cursor-pointer"
                              >
                                {isDownloading ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                                ) : (
                                  <Download className="w-3.5 h-3.5 mr-1.5 text-slate-500" />
                                )}
                                Download Call Letter
                              </Button>

                              <Button
                                size="sm"
                                disabled={isSending}
                                onClick={() => handleSendCallLetter(cand)}
                                className="rounded-xl bg-[#0b4a8f] hover:bg-[#08386b] text-white text-xs font-bold h-8 px-3 shadow-sm cursor-pointer"
                              >
                                {isSending ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                                ) : (
                                  <Mail className="w-3.5 h-3.5 mr-1.5" />
                                )}
                                Send Gmail / SMTP
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </TabsContent>

        {/* ═══════════════════ SUB-PANEL 2: FELLOWSHIP OFFER LETTERS ═══════════════════ */}
        <TabsContent value="offer_letters" className="space-y-6">
          {/* Full Customizer Card with Live Visual Preview */}
          <Card className="rounded-2xl border-2 border-[#0b4a8f]/20 bg-white shadow-md overflow-hidden">
            <CardHeader className="pb-4 bg-gradient-to-r from-blue-50/60 via-slate-50 to-white border-b border-slate-100">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <CardTitle className="text-lg font-black text-slate-900 flex items-center gap-2">
                    <Sparkles className="w-5 h-5 text-[#0b4a8f]" />
                    Interactive Fellowship Offer Letter Generator & Customizer
                  </CardTitle>
                  <CardDescription className="text-xs text-slate-500 font-medium mt-0.5">
                    Select a candidate, edit any detail (<strong>Name, Address, Specialty, Hospital Unit, Stipend ₹, CMO</strong>), and download the official PDF.
                  </CardDescription>
                </div>

                <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={downloadingId === "offer_blank_template"}
                    onClick={handleDownloadBlankOfferTemplate}
                    className="rounded-xl border-[#0b4a8f]/30 text-[#0b4a8f] hover:bg-[#0b4a8f]/5 font-bold text-xs h-8 px-3 cursor-pointer"
                  >
                    {downloadingId === "offer_blank_template" ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                    ) : (
                      <Download className="w-3.5 h-3.5 mr-1.5" />
                    )}
                    Blank Template PDF
                  </Button>
                  <Badge className="bg-[#0b4a8f] text-white font-black text-[10px] uppercase tracking-wider px-3 py-1.5 shadow-sm">
                    Official Institutional Format
                  </Badge>
                </div>
              </div>
            </CardHeader>

            <CardContent className="p-6 space-y-6">
              {/* Form Input Fields Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {/* 1. Candidate Select */}
                <div className="space-y-1.5">
                  <Label className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                    Select Candidate / Target Mode *
                  </Label>
                  <select
                    value={selectedCandidateId || 0}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (val === 0) {
                        setSelectedCandidateId(0);
                        setCustomName("Tejaswini");
                        setCustomCandidateCode("SAV-2027-001");
                        setCustomSpecialty("Vitreo Retina");
                        setCustomDuration(24);
                        setCustomInterviewDate("07.12.2026, Monday");
                      } else {
                        const c = candidates.find((x) => x.id === val);
                        if (c) handleSelectCandidate(c);
                      }
                    }}
                    className="w-full h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-900 shadow-sm"
                  >
                    <option value={0}>✨ On-Demand / Custom Doctor (Dr. {cleanDoctorName(customName) || "Tejaswini"})</option>
                    {candidates.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.fullName} ({c.candidateCode}) — {c.status.replace(/_/g, " ")}
                      </option>
                    ))}
                  </select>
                </div>

                {/* 2. Doctor Name (Editable) */}
                <div className="space-y-1.5">
                  <Label className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                    Doctor Full Name (Exclude 'Dr.') *
                  </Label>
                  <Input
                    value={customName}
                    onChange={(e) => {
                      const clean = e.target.value.replace(/^(?:\s*(?:dr\.?|doctor)\s*)+/gi, "");
                      setCustomName(clean);
                      patchActiveOfferDraft({ candidateName: clean });
                    }}
                    placeholder="e.g. Aakanksha Bindal (do not type Dr.)"
                    className="rounded-xl border-slate-200 text-xs font-bold h-10"
                  />
                  <span className="text-[10px] text-slate-400 font-medium block">
                    In Letter: <strong>Dr. {cleanDoctorName(customName || activeCandidate?.fullName)}</strong>
                  </span>
                </div>

                {/* 3. Specialty (Manual Input + Quick-Pick Datalist) */}
                <div className="space-y-1.5">
                  <Label className="text-[10px] font-black uppercase tracking-widest text-[#0b4a8f]">
                    Allocated Subspecialty (Manual Entry) *
                  </Label>
                  <Input
                    list="offer-specialities-list"
                    value={customSpecialty}
                    onChange={(e) => {
                      const val = e.target.value;
                      setCustomSpecialty(val);
                      const nextDur = getFellowshipDurationMonths(val);
                      setCustomDuration(nextDur);
                      patchActiveOfferDraft({ specialization: val, duration: nextDur });
                    }}
                    placeholder="Type or select speciality..."
                    className="rounded-xl border-blue-300 bg-white text-xs font-bold text-[#0b4a8f] shadow-sm h-10"
                  />
                  <datalist id="offer-specialities-list">
                    {specialtyOptions.map((sp) => (
                      <option key={sp} value={sp} />
                    ))}
                  </datalist>
                  {selectedUnitSeatSpecs.length > 0 ? (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {selectedUnitSeatSpecs.map((s) => (
                        <button
                          key={s.speciality}
                          type="button"
                          onClick={() => {
                            const nextDur = getFellowshipDurationMonths(s.speciality);
                            setCustomSpecialty(s.speciality);
                            setCustomDuration(nextDur);
                            patchActiveOfferDraft({ specialization: s.speciality, duration: nextDur });
                          }}
                          className={`px-2 py-0.5 rounded-md text-[10px] font-bold border transition-all ${
                            customSpecialty.toLowerCase() === s.speciality.toLowerCase()
                              ? "bg-[#0b4a8f] text-white border-[#0b4a8f]"
                              : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-blue-50"
                          }`}
                        >
                          {s.speciality} ({Math.max(0, s.total - s.allocated)}/{s.total})
                        </button>
                      ))}
                    </div>
                  ) : (
                    <span className="text-[10px] text-slate-400 font-medium block">
                      Type any speciality manually or choose from suggestions
                    </span>
                  )}
                </div>

                {/* 4. Hospital Unit (Dropdown -> Auto-matches Unit CMO) */}
                <div className="space-y-1.5">
                  <Label className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                    Hospital Unit / Center *
                  </Label>
                  <select
                    value={customUnitId}
                    onChange={(e) => handleUnitChange(Number(e.target.value))}
                    className="w-full h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-900 shadow-sm"
                  >
                    {units.map((u) => (
                      <option key={u.id} value={u.id}>
                        Sankara Eye Hospital – {u.name}
                      </option>
                    ))}
                  </select>
                  <span className="text-[10px] text-emerald-700 font-semibold block">
                    Auto-matches Unit&apos;s CMO below
                  </span>
                </div>

                {/* 5. Monthly Stipend (Manual INR Input) */}
                <div className="space-y-1.5">
                  <Label className="text-[10px] font-black uppercase tracking-widest text-[#0b4a8f] flex items-center gap-1">
                    <IndianRupee className="w-3 h-3" />
                    Monthly Stipend (Manual INR ₹) *
                  </Label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 font-bold text-slate-400 text-xs">₹</span>
                    <Input
                      type="number"
                      min={0}
                      placeholder="Enter monthly stipend..."
                      value={customStipend}
                      onChange={(e) => {
                        setCustomStipend(e.target.value);
                        patchActiveOfferDraft({ stipend: e.target.value });
                      }}
                      className="pl-7 rounded-xl border-blue-300 bg-white text-xs font-black text-[#0b4a8f] shadow-sm h-10"
                    />
                  </div>
                  <span className="text-[10px] text-slate-500 font-medium block truncate" title={formatStipendWordsClient(customStipend)}>
                    {formatStipendWordsClient(customStipend)}
                  </span>
                </div>

                {/* 6. Chief Medical Officer (Unit Matched, Editable) */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <Label className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                      Reporting Unit CMO *
                    </Label>
                    <button
                      type="button"
                      onClick={() => {
                        const unitObj = units.find((u) => u.id === customUnitId);
                        const resetCmo = resolveCmoFromUnit(customUnitName, unitObj?.cmoName);
                        setCustomCmo(resetCmo);
                        patchActiveOfferDraft({ cmoName: resetCmo });
                      }}
                      className="text-[10px] font-bold text-[#0b4a8f] hover:underline"
                    >
                      Match Unit CMO
                    </button>
                  </div>
                  <Input
                    value={customCmo}
                    onChange={(e) => {
                      setCustomCmo(e.target.value);
                      patchActiveOfferDraft({ cmoName: e.target.value });
                    }}
                    placeholder="Enter Unit CMO name (or configure in Health Units)"
                    className="rounded-xl border-slate-200 text-xs font-semibold h-10"
                  />
                </div>

                {/* 7. Tenure (Months) & Joining Date */}
                <div className="space-y-1.5">
                  <Label className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                    Duration (Months) &amp; Effective Date
                  </Label>
                  <div className="grid grid-cols-3 gap-2">
                    <Input
                      type="number"
                      min={1}
                      max={60}
                      value={customDuration}
                      onChange={(e) => {
                        const val = Number(e.target.value) || 18;
                        setCustomDuration(val);
                        patchActiveOfferDraft({ duration: val });
                      }}
                      className="rounded-xl border-slate-200 text-xs font-bold h-10 text-center"
                      title="Duration in Months"
                    />
                    <Input
                      value={customEffectiveDate}
                      onChange={(e) => {
                        setCustomEffectiveDate(e.target.value);
                        patchActiveOfferDraft({ effectiveDate: e.target.value });
                      }}
                      placeholder="11.01.2027, Monday"
                      className="col-span-2 rounded-xl border-slate-200 text-xs font-medium h-10"
                    />
                  </div>
                </div>

                {/* 8. Interview Date */}
                <div className="space-y-1.5">
                  <Label className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                    Interview Reference Date
                  </Label>
                  <select
                    value={customInterviewDate}
                    onChange={(e) => {
                      setCustomInterviewDate(e.target.value);
                      patchActiveOfferDraft({ interviewDate: e.target.value });
                    }}
                    className="w-full h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-900 shadow-sm"
                  >
                    <option value="07.12.2026, Monday">07.12.2026, Monday (7th Dec — Retina)</option>
                    <option value="08.12.2026, Tuesday">08.12.2026, Tuesday (8th Dec — Anterior)</option>
                    {customInterviewDate !== "07.12.2026, Monday" && customInterviewDate !== "08.12.2026, Tuesday" && (
                      <option value={customInterviewDate}>{customInterviewDate}</option>
                    )}
                  </select>
                </div>

                {/* 9. Address (Editable) */}
                <div className="sm:col-span-2 space-y-1.5">
                  <Label className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                    Candidate Residential Address *
                  </Label>
                  <Input
                    value={customAddress}
                    onChange={(e) => {
                      setCustomAddress(e.target.value);
                      patchActiveOfferDraft({ address: e.target.value });
                    }}
                    placeholder="e.g. HINDI VIDHYA BHAWAN KE PASS, WARD NO 32, SIKAR"
                    className="rounded-xl border-slate-200 text-xs font-medium h-10"
                  />
                </div>

                {/* 10. Mandatory Induction (Editable) */}
                <div className="sm:col-span-2 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                      Mandatory Induction Program *
                    </Label>
                    <span className="inline-flex items-center px-2 py-0.5 rounded text-[9px] font-black uppercase tracking-wider bg-emerald-100 text-emerald-800 border border-emerald-300">
                      Bengaluru Central
                    </span>
                  </div>
                  <Input
                    value={customInductionDate}
                    onChange={(e) => {
                      setCustomInductionDate(e.target.value);
                      patchActiveOfferDraft({ inductionDate: e.target.value });
                    }}
                    placeholder="e.g. 07.01.2027 & 08.01.2027 (Thursday & Friday) at Bengaluru"
                    className="rounded-xl border-slate-200 text-xs font-semibold h-10"
                  />
                </div>
              </div>

              {/* Live Visual Letter Mockup Box (With Real Header Logos) */}
              <div className="p-6 rounded-2xl bg-slate-50 border-2 border-slate-200/80 space-y-4">
                <div className="flex items-center justify-between pb-3 border-b border-slate-200">
                  <span className="text-xs font-black text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                    <FileCheck className="w-4 h-4 text-[#0b4a8f]" />
                    Official Document Layout Preview
                  </span>
                  <span className="text-[10px] text-slate-500 font-medium">A4 Institutional Format (2 Pages)</span>
                </div>

                {/* Document Paper Mockup */}
                <div className="bg-white p-6 md:p-8 rounded-xl border border-slate-200 shadow-sm space-y-4 max-w-3xl mx-auto font-serif text-slate-800 text-xs">
                  {/* Logos Header Bar */}
                  <div className="flex items-center justify-between border-b-2 border-[#0b4a8f] pb-3">
                    <img src={sefLogoUrl} alt="Sankara Eye Foundation" className="h-10 object-contain" />
                    <div className="text-center px-4">
                      <h2 className="text-sm font-black text-[#0b4a8f] tracking-wide font-sans uppercase">
                        Sankara Academy of Vision
                      </h2>
                      <p className="text-[9px] text-slate-600 font-sans">
                        Educational unit of Sankara Eye Foundation, India
                      </p>
                    </div>
                    <img src={savLogoUrl} alt="Academy of Vision" className="h-12 object-contain" />
                  </div>

                  {/* Letter Body Preview */}
                  <div className="text-right text-[11px] font-bold text-slate-700">
                    Date: {new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}
                  </div>

                  <div className="space-y-0.5">
                    <p className="font-bold text-sm text-slate-900">Dear Dr. {cleanDoctorName(customName || activeCandidate?.fullName)}</p>
                    <p className="text-[11px] text-slate-600 uppercase">{customAddress}</p>
                  </div>

                  <div className="text-center py-1">
                    <h3 className="font-bold text-sm text-[#0b4a8f] underline underline-offset-4">
                      Sub: Fellowship Offer Letter
                    </h3>
                  </div>

                  <p className="text-[11px] leading-relaxed">
                    This refers to your interview dated for our Fellowship program on <strong>{customInterviewDate}</strong>.
                  </p>

                  <p className="text-[11px] leading-relaxed">
                    <strong>Sankara Academy of Vision</strong>, Educational unit of{" "}
                    <strong>Sankara Eye Foundation, India</strong> is pleased to offer you fellowship in{" "}
                    <strong>{customSpecialty}</strong> at{" "}
                    <strong>Sankara Eye Hospital – {customUnitName}</strong> for a period of{" "}
                    <strong>{customDuration} Months</strong> effective <strong>{customEffectiveDate}</strong>. You shall
                    report to duty on <strong>{customEffectiveDate}</strong>.
                  </p>

                  {/* Structured Appointment & Reporting Authority Table */}
                  <div className="rounded-xl border border-slate-200 overflow-hidden shadow-xs">
                    <div className="bg-slate-100 px-3 py-2 border-b border-slate-200 font-bold text-xs text-[#0b4a8f] uppercase tracking-wider font-sans">
                      Fellowship Appointment & Reporting Details
                    </div>
                    <table className="w-full text-left text-xs font-sans">
                      <tbody className="divide-y divide-slate-100">
                        <tr className="bg-white">
                          <td className="py-2 px-3 font-bold text-slate-500 w-1/3">Selected Doctor</td>
                          <td className="py-2 px-3 font-bold text-slate-900">Dr. {cleanDoctorName(customName || activeCandidate?.fullName)}</td>
                        </tr>
                        <tr className="bg-slate-50/60">
                          <td className="py-2 px-3 font-bold text-slate-500">Allocated Subspecialty</td>
                          <td className="py-2 px-3 font-bold text-[#0b4a8f]">{customSpecialty}</td>
                        </tr>
                        <tr className="bg-white">
                          <td className="py-2 px-3 font-bold text-slate-500">Assigned Hospital Unit</td>
                          <td className="py-2 px-3 font-bold text-slate-900">Sankara Eye Hospital – {customUnitName}</td>
                        </tr>
                        <tr className="bg-slate-50/60">
                          <td className="py-2 px-3 font-bold text-slate-500">Reporting Authority</td>
                          <td className="py-2 px-3 font-bold text-emerald-800">{customCmo}</td>
                        </tr>
                        <tr className="bg-white">
                          <td className="py-2 px-3 font-bold text-slate-500">Tenure & Start Date</td>
                          <td className="py-2 px-3 font-bold text-slate-900">{customDuration} Months (Effective from {customEffectiveDate})</td>
                        </tr>
                        <tr className="bg-slate-50/60">
                          <td className="py-2 px-3 font-bold text-slate-500">Monthly Stipend</td>
                          <td className="py-2 px-3 font-bold text-[#0b4a8f]">₹ {Number(customStipend || 40000).toLocaleString("en-IN")}/- per month</td>
                        </tr>
                        <tr className="bg-white">
                          <td className="py-2 px-3 font-bold text-slate-500">Mandatory Induction</td>
                          <td className="py-2 px-3 font-bold text-slate-900 flex items-center gap-1.5 flex-wrap">
                            <span>{customInductionDate}</span>
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  {/* Section A */}
                  <div className="space-y-1.5 pt-2">
                    <h4 className="font-bold text-xs text-[#0b4a8f] uppercase tracking-wide font-sans">
                      Section A: Stipend, Deposit, Leave &amp; Core Terms
                    </h4>
                    <ol className="list-decimal pl-5 space-y-1 text-[11px] leading-relaxed text-slate-700 font-sans">
                      <li><strong>Induction Program:</strong> Mandatory two-day induction program scheduled at Sankara Eye Hospital, Bengaluru on <strong>{customInductionDate}</strong>.</li>
                      <li><strong>Monthly Stipend:</strong> Stipend of ₹ {Number(customStipend || 40000).toLocaleString("en-IN")}/- per month subject to income tax and other statutory deductions as applicable.</li>
                      <li><strong>Security Deposit:</strong> Entire first month stipend and 15 days of second &amp; third months&rsquo; stipend held interest-free and paid back only after successful completion of the fellowship.</li>
                      <li><strong>Earned Leave:</strong> Eligible for 1-day earned leave for each completed month of tenure apart from declared holidays.</li>
                      <li><strong>Appointment &amp; Compliance:</strong> Fellowship Appointment letter together with terms &amp; conditions handed over on date of joining duty; strict adherence to all policies of Sankara Eye Foundation, India.</li>
                    </ol>
                  </div>

                  {/* Section B */}
                  <div className="space-y-1.5 pt-2">
                    <h4 className="font-bold text-xs text-[#0b4a8f] uppercase tracking-wide font-sans">
                      Section B: Hospital Regulations, Training Terms &amp; Mandatory Documents
                    </h4>
                    <ol className="list-decimal pl-5 space-y-1 text-[11px] leading-relaxed text-slate-700 font-sans" start={6}>
                      <li><strong>Reporting CMO:</strong> Report to <strong>{customCmo}</strong> at Sankara Eye Hospital – {customUnitName}.</li>
                      <li><strong>Deputation:</strong> Possible deputation to other units of Sankara hospitals during your fellowship tenure to maximize surgical volume.</li>
                      <li><strong>Extension of Fellowship:</strong> Extension of Fellowship Course is not possible; in rare cases Dean-SAV may approve, then extension duration shall not be beyond 3 months and it shall be a non-stipendable period.</li>
                      <li><strong>Training Cost Reimbursement:</strong> In the event the Fellowship is discontinued by you or by SAV (including disciplinary or performance-related actions), training &amp; accommodation costs incurred by SAV / Sankara Eye Foundation must be reimbursed and will not be adjustable against on-hold or monthly stipend.</li>
                      <li><strong>External Examinations (ICO/FICO):</strong> Prior written application and approval from the Unit CMO and Dean SAV are mandatory; leave is subject to their approval and discretion.</li>
                      <li><strong>Damage to Hospital Property:</strong> Any damage to Hospital property, instruments, or books due to mishandling or negligence must be compensated from the fellowship deposit partially or collectively.</li>
                      <li><strong>SAV Uniform Policy:</strong> Mandatory wearing of institute-issued apron or your scrubs on all working days while on duty.</li>
                      <li><strong>Certification:</strong> Certification of fellowship is based on periodic evaluations during and on completion of the training period based on communicated norms.</li>
                      <li><strong>Mandatory Documents:</strong> Bring 3 passport-size photos with Originals &amp; mandatory photocopies of MBBS, DOMS/MS/Dip. NB Certificates, Medical Council Registration, Medical Fitness Certificate, PAN card, Residential &amp; Age proofs on joining.</li>
                      <li><strong>Acceptance Validation:</strong> Validate acceptance within 3 days via email to <strong>radhika@sankaraeye.com</strong>; no response invalidates the offer.</li>
                    </ol>
                  </div>

                  <p className="text-xs font-bold text-slate-800 pt-2 font-sans">
                    Our journey together will certainly be inspiring, challenging, rewarding and satisfying.
                  </p>

                  <div className="pt-3 flex flex-wrap items-end justify-between gap-4 border-t border-slate-100">
                    <div>
                      <p className="text-xs font-sans">Wishing you the very best,</p>
                      <div className="h-10" aria-hidden="true" />
                      <p className="font-bold text-sm text-[#0b4a8f] font-sans">Dr. Kaushik Murali</p>
                      <p className="text-[10px] text-slate-500 font-sans">
                        President &bull; Medical Administration, Quality & Education
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={downloadingId === "offer_blank_template"}
                        onClick={handleDownloadBlankOfferTemplate}
                        className="rounded-xl border-slate-300 text-slate-700 font-bold hover:bg-slate-100 text-xs h-9 px-3.5 cursor-pointer font-sans"
                      >
                        {downloadingId === "offer_blank_template" ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                        ) : (
                          <Download className="w-3.5 h-3.5 mr-1.5" />
                        )}
                        Blank Template
                      </Button>

                      <Button
                        size="sm"
                        variant="outline"
                        disabled={downloadingId === `offer_${activeCandidate?.id}`}
                        onClick={() => handleDownloadOfferLetter()}
                        className="rounded-xl border-slate-300 text-slate-800 font-bold hover:bg-slate-100 text-xs h-9 px-4 cursor-pointer font-sans"
                      >
                        {downloadingId === `offer_${activeCandidate?.id}` ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                        ) : (
                          <Download className="w-3.5 h-3.5 mr-1.5" />
                        )}
                        Download Offer PDF
                      </Button>

                      <Button
                        size="sm"
                        disabled={sendingEmailId === `send_offer_${activeCandidate?.id}`}
                        onClick={() => handleSendOfferLetter()}
                        className="rounded-xl bg-[#0b4a8f] hover:bg-[#08386b] text-white font-bold text-xs h-9 px-4 shadow-sm cursor-pointer font-sans"
                      >
                        {sendingEmailId === `send_offer_${activeCandidate?.id}` ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                        ) : (
                          <Send className="w-3.5 h-3.5 mr-1.5" />
                        )}
                        Send Email with PDF
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Directory of Post-Exam & Candidate Doctors for Offer Letters */}
          <Card className="rounded-2xl border-slate-200/80 bg-white shadow-sm overflow-hidden">
            <CardHeader className="pb-3 border-b border-slate-100 bg-slate-50/50 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-sm font-black text-slate-900 flex items-center gap-2">
                    <Users className="w-4 h-4 text-[#0b4a8f]" />
                    Post-Exam Offer Letters Directory — Configure, Download PDF &amp; Email
                  </CardTitle>
                  <CardDescription className="text-xs text-slate-500 font-medium mt-0.5">
                    Click <strong>&ldquo;Configure&rdquo;</strong> to edit <strong>Unit, Unit CMO, Speciality &amp; Stipend</strong> above — each row keeps its configured offer details.
                  </CardDescription>
                </div>
                <Badge variant="outline" className="text-xs font-bold bg-white text-slate-700 self-start sm:self-auto">
                  {filteredOfferCandidates.length} Shown ({candidates.length} Total)
                </Badge>
              </div>

              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="relative flex-1 max-w-sm">
                  <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <Input
                    placeholder="Search name, code, unit, speciality..."
                    value={offerSearch}
                    onChange={(e) => setOfferSearch(e.target.value)}
                    className="pl-9 h-9 rounded-xl border-slate-200 bg-white text-xs font-medium"
                  />
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <Button
                    size="sm"
                    variant={offerStageFilter === "post_exam" ? "default" : "outline"}
                    onClick={() => setOfferStageFilter("post_exam")}
                    className={`rounded-xl text-xs font-bold h-8 ${offerStageFilter === "post_exam" ? "bg-[#0b4a8f] text-white" : ""}`}
                  >
                    Post-Exam ({postExamCount})
                  </Button>
                  <Button
                    size="sm"
                    variant={offerStageFilter === "allocated" ? "default" : "outline"}
                    onClick={() => setOfferStageFilter("allocated")}
                    className={`rounded-xl text-xs font-bold h-8 ${offerStageFilter === "allocated" ? "bg-emerald-700 text-white" : "text-emerald-700"}`}
                  >
                    Selected ({allocatedCount})
                  </Button>
                  <Button
                    size="sm"
                    variant={offerStageFilter === "all" ? "default" : "outline"}
                    onClick={() => setOfferStageFilter("all")}
                    className={`rounded-xl text-xs font-bold h-8 ${offerStageFilter === "all" ? "bg-slate-900 text-white" : ""}`}
                  >
                    All Candidates ({candidates.length})
                  </Button>
                </div>
              </div>
            </CardHeader>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/75 text-[10px] font-black uppercase tracking-wider text-slate-500">
                    <th className="py-3 px-4">Doctor Name &amp; Stage</th>
                    <th className="py-3 px-4">Subspecialty (Manual)</th>
                    <th className="py-3 px-4">Hospital Unit &amp; CMO</th>
                    <th className="py-3 px-4">Duration &amp; Stipend</th>
                    <th className="py-3 px-4 text-right">Offer Letter Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredOfferCandidates.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-10 text-center space-y-2">
                        <p className="text-sm font-bold text-slate-700">
                          {candidates.length === 0
                            ? "No registered candidates found."
                            : "No candidates match the selected Post-Exam filter."}
                        </p>
                        {candidates.length > 0 && offerStageFilter !== "all" && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setOfferStageFilter("all")}
                            className="rounded-xl text-xs font-bold"
                          >
                            Show All Candidates ({candidates.length})
                          </Button>
                        )}
                      </td>
                    </tr>
                  ) : (
                    filteredOfferCandidates.map((cand) => {
                      const draft = getEffectiveOfferDraft(cand);
                      const stipendNum = Number(String(draft.stipend).replace(/[^0-9]/g, "") || 40000);
                      const isSelected = selectedCandidateId === cand.id;
                      const isDownloading = downloadingId === `offer_${cand.id}`;
                      const isSending = sendingEmailId === `send_offer_${cand.id}`;
                      const isSent = Boolean(cand.offerSent || sentOfferIds.has(cand.id));

                      return (
                      <tr key={cand.id} className={`hover:bg-slate-50/60 transition-colors ${isSelected ? "bg-blue-50/40" : ""}`}>
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-bold text-slate-900">Dr. {cleanDoctorName(cand.fullName)}</span>
                            {cand.status === "allocated" && (
                              <Badge className="bg-emerald-100 text-emerald-800 border-emerald-200 text-[9px] font-black uppercase">
                                Selected
                              </Badge>
                            )}
                            {cand.status === "interview_completed" && (
                              <Badge className="bg-blue-100 text-blue-800 border-blue-200 text-[9px] font-black uppercase">
                                Interviewed
                              </Badge>
                            )}
                            {isSent && (
                              <Badge className="bg-purple-100 text-purple-800 border-purple-200 text-[9px] font-black uppercase">
                                <CheckCircle2 className="w-2.5 h-2.5 mr-1" /> Offer Emailed
                              </Badge>
                            )}
                          </div>
                          <div className="text-[10px] text-slate-500 font-mono flex items-center gap-1.5 mt-0.5">
                            <span className="font-bold text-[#0b4a8f]">{cand.candidateCode}</span>
                            <span>•</span>
                            <span>{cand.email}</span>
                          </div>
                        </td>

                        <td className="py-3 px-4">
                          <div className="font-bold text-slate-800">{draft.specialization}</div>
                          <span className="text-[10px] text-slate-500">{draft.duration} Months</span>
                        </td>

                        <td className="py-3 px-4">
                          <div className="font-bold text-slate-900 flex items-center gap-1">
                            <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span>Sankara Eye Hospital – {draft.unitName}</span>
                          </div>
                          <span className="text-[10px] text-indigo-700 font-semibold block truncate max-w-[230px]" title={draft.cmoName}>
                            CMO: {draft.cmoName}
                          </span>
                        </td>

                        <td className="py-3 px-4">
                          <div className="font-black text-[#0b4a8f] flex items-center gap-1">
                            <IndianRupee className="w-3 h-3" />
                            {stipendNum.toLocaleString("en-IN")} / month
                          </div>
                          <span className="text-[10px] text-slate-400">
                            {candidateOfferOverrides[cand.id] ? "Custom configured" : "Default / Standard"}
                          </span>
                        </td>

                        <td className="py-3 px-4 text-right">
                          <div className="flex items-center justify-end gap-2">
                            <Button
                              size="sm"
                              variant={isSelected ? "default" : "outline"}
                              onClick={() => handleSelectCandidate(cand)}
                              className={`rounded-xl text-xs font-bold h-8 px-3 cursor-pointer ${
                                isSelected ? "bg-[#0b4a8f] text-white" : "border-slate-200 text-slate-700"
                              }`}
                            >
                              <Edit3 className="w-3.5 h-3.5 mr-1" />
                              {isSelected ? "Editing Above" : "Configure"}
                            </Button>

                            <Button
                              size="sm"
                              variant="outline"
                              disabled={isDownloading}
                              onClick={() => {
                                handleSelectCandidate(cand);
                                void handleDownloadOfferLetter(cand);
                              }}
                              className="rounded-xl border-slate-200 text-slate-700 hover:bg-slate-100 text-xs font-bold h-8 px-3 cursor-pointer"
                            >
                              {isDownloading ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" />
                              ) : (
                                <Download className="w-3.5 h-3.5 mr-1 text-slate-500" />
                              )}
                              PDF
                            </Button>

                            <Button
                              size="sm"
                              disabled={isSending}
                              onClick={() => {
                                handleSelectCandidate(cand);
                                void handleSendOfferLetter(cand);
                              }}
                              className="rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold h-8 px-3 shadow-sm cursor-pointer"
                            >
                              {isSending ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" />
                              ) : (
                                <Mail className="w-3.5 h-3.5 mr-1" />
                              )}
                              {isSent ? "Resend Email" : "Send Email"}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
                </tbody>
              </table>
            </div>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
