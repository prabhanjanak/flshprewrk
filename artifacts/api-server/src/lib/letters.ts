import "./afm-fonts";
import PDFDocument from "pdfkit";
import path from "path";
import fs from "fs";

export interface CallLetterData {
  candidateName: string;
  candidateCode?: string;
  specialization: string;
  email: string;
  phone?: string | null;
  address?: string | null;
  applicationId?: string | number;
  interviewDate?: string;
  reportingTime?: string;
  venue?: string;
}

export interface OfferLetterData {
  candidateName: string;
  candidateCode?: string;
  specialization: string;
  unitName: string;
  cmoName?: string;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  durationMonths?: number;
  effectiveDate?: string;
  stipendAmount?: string;
  stipendWords?: string;
  issuanceDate?: string;
  interviewDate?: string;
  inductionDate?: string;
  isBlankTemplate?: boolean;
}

export function numberToWordsIndian(num: number): string {
  if (!Number.isFinite(num) || num <= 0) return "Rupees Zero Only";
  const rounded = Math.round(num);
  const a = [
    "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
    "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"
  ];
  const b = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

  function inWords(n: number): string {
    if (n < 20) return a[n];
    if (n < 100) return b[Math.floor(n / 10)] + (n % 10 ? " " + a[n % 10] : "");
    if (n < 1000) return a[Math.floor(n / 100)] + " Hundred" + (n % 100 ? " and " + inWords(n % 100) : "");
    if (n < 100000) return inWords(Math.floor(n / 1000)) + " Thousand" + (n % 1000 ? " " + inWords(n % 1000) : "");
    if (n < 10000000) return inWords(Math.floor(n / 100000)) + " Lakh" + (n % 100000 ? " " + inWords(n % 100000) : "");
    return inWords(Math.floor(n / 10000000)) + " Crore" + (n % 10000000 ? " " + inWords(n % 10000000) : "");
  }

  return `Rupees ${inWords(rounded).trim()} Only`;
}

export function resolveUnitCmoName(_unitName?: string | null, dbCmoName?: string | null): string {
  if (dbCmoName && dbCmoName.trim()) {
    return dbCmoName.trim();
  }
  return "Chief Medical Officer";
}

export function formatReportingAuthority(rawCmo?: string | null, unitName?: string | null): string {
  const base = resolveUnitCmoName(unitName, rawCmo);
  const stripped = base.trim();
  if (/^chief medical officer$/i.test(stripped)) {
    return "Chief Medical Officer";
  }
  const clean = cleanDoctorName(stripped);
  if (!clean) return "Chief Medical Officer";
  const hasDesignation = /(?:-|–|—|\b(cmo|chief medical officer|trustee|director|consultant|head|dean)\b)/i.test(clean);
  return hasDesignation ? `Dr. ${clean}` : `Dr. ${clean} - Chief Medical Officer`;
}

export function formatHospitalUnitDisplay(rawUnit?: string | null): string {
  const unit = (rawUnit || "Bangalore").trim();
  const stripped = unit.replace(/^sankara\s+eye\s+hospital\s*[-–—,:]?\s*/i, "").trim();
  return `Sankara Eye Hospital – ${stripped || "Bangalore"}`;
}

export function isRetinaSpecialty(specialization: string | null | undefined): boolean {
  if (!specialization) return false;
  const lower = specialization.toLowerCase().trim();
  if (lower.includes("retina") || lower.includes("vitreo") || lower.includes("vrs")) return true;
  if (/\b(vr|mr|v\.r|m\.r)\b/i.test(specialization)) return true;
  return false;
}

export function getDefaultFellowshipDurationMonths(specialization: string | null | undefined): number {
  const s = (specialization || "").toLowerCase().trim();
  if (s.includes("iol") || s.includes("cataract")) return 18;
  if (s.includes("medical retina") || (s.includes("retina") && (s.includes("mr") || s.includes("medical")))) return 18;
  return 24;
}

export function formatPhaseDurations(specialization: string | null | undefined, rawDuration?: number | string | null): {
  phase1: string;
  phase2: string;
  phaseSummary: string;
  tenureText: string;
  totalMonths: number;
} {
  const spec = (specialization || "").toLowerCase().trim();
  const explicitMonths = rawDuration != null && !isNaN(Number(rawDuration)) && Number(rawDuration) > 0
    ? Number(rawDuration)
    : null;
  const m = explicitMonths ?? getDefaultFellowshipDurationMonths(specialization);

  if (spec.includes("cataract") || spec.includes("iol")) {
    return {
      phase1: `${m} Months (Cataract & IOL)`,
      phase2: "Not Applicable",
      phaseSummary: `Phase 1: ${m} Months`,
      tenureText: `${m} Months`,
      totalMonths: m,
    };
  }
  if (spec.includes("medical retina") || (spec.includes("retina") && (spec.includes("mr") || spec.includes("medical")))) {
    return {
      phase1: `${m} Months (Medical Retina)`,
      phase2: "Not Applicable",
      phaseSummary: `Phase 1: ${m} Months`,
      tenureText: `${m} Months`,
      totalMonths: m,
    };
  }
  if (spec.includes("vitreo") || spec.includes("vrs") || (spec.includes("retina") && !spec.includes("medical"))) {
    return {
      phase1: "Not Applicable",
      phase2: `${m} Months (Vitreo Retina)`,
      phaseSummary: `Phase 2: ${m} Months`,
      tenureText: `${m} Months`,
      totalMonths: m,
    };
  }
  // Glaucoma, Cornea, Pediatric, Phaco Refractive, Oculoplasty (all 24 months: 6 Months IOL + 18 Months Speciality)
  return {
    phase1: "6 Months (IOL)",
    phase2: `${Math.max(0, m - 6)} Months (Speciality)`,
    phaseSummary: `Phase 1: 6 Months (IOL) + Phase 2: ${Math.max(0, m - 6)} Months (Speciality)`,
    tenureText: `${m} Months`,
    totalMonths: m,
  };
}

export function cleanDoctorName(rawName: string | null | undefined): string {
  if (!rawName) return "";
  // Strip all repeated leading Dr, Dr., DR, Doctor prefixes
  return rawName.replace(/^(?:\s*(?:dr\.?|doctor)\s*)+/gi, "").trim();
}

export function formatDoctorName(rawName: string | null | undefined): string {
  const clean = cleanDoctorName(rawName);
  return clean ? `Dr. ${clean}` : "";
}

export function getLogoPaths() {
  const root = process.cwd();
  const tryPaths = [
    path.join(__dirname, "assets"),
    path.join(__dirname, "../assets"),
    path.join(__dirname, "../../assets"),
    path.join(root, "api", "assets"),
    path.join(root, "assets"),
    path.join(root, "artifacts", "api-server", "assets"),
    path.join(root, "..", "fellowship-exam", "public", "assets"),
    path.join(root, "extracted_logos"),
  ];

  let sefLogo: string | null = null;
  let savLogo: string | null = null;

  for (const dir of tryPaths) {
    const sef = path.join(dir, "sankara_eye_foundation_logo.png");
    const sav = path.join(dir, "sankara_academy_vision_logo.png");
    if (!sefLogo && fs.existsSync(sef)) sefLogo = sef;
    if (!savLogo && fs.existsSync(sav)) savLogo = sav;
  }

  return { sefLogo, savLogo };
}

// ── 1. Call Letter PDF Generator (Verbatim SAV Word Document Standard, Exactly 2 Pages) ──
export async function generateCallLetterPdf(data: CallLetterData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const isRetina = isRetinaSpecialty(data.specialization);
      const doc = new PDFDocument({
        size: "A4",
        margins: { top: 28, bottom: 20, left: 42, right: 42 },
        bufferPages: true,
        autoFirstPage: false,
      });
      const buffers: Buffer[] = [];

      doc.on("data", (chunk) => buffers.push(chunk));
      doc.on("end", () => resolve(Buffer.concat(buffers)));

      const colors = {
        navy: "#0b4a8f",
        darkNavy: "#062b54",
        dark: "#1e293b",
        slate: "#334155",
        lightSlate: "#64748b",
        border: "#cbd5e1",
        accent: "#d97706",
        tableHeader: "#e2e8f0",
      };

      const left = 40;
      const contentWidth = 515;
      const { sefLogo, savLogo } = getLogoPaths();

      const defaultInterviewDate = isRetina ? "07.12.2026, Monday" : "08.12.2026, Tuesday";
      const interviewDate = data.interviewDate || defaultInterviewDate;
      const reportingTime = data.reportingTime || "8:00 AM Sharp";
      const venue = data.venue || "Sankara Eye Hospital, Varthur Main Road, Kundalahalli Gate, Bengaluru – 560037";
      const offerDayText = isRetina ? "07.12.2026 (Monday)" : "08.12.2026 (Tuesday)";

      const letterTitle = isRetina
        ? "FELLOWSHIP INTERVIEW CALL LETTER — VITREO RETINA (VR) & MEDICAL RETINA (MR)"
        : "FELLOWSHIP INTERVIEW CALL LETTER — ANTERIOR SEGMENT & SUBSPECIALTIES";

      const cleanName = cleanDoctorName(data.candidateName);

      // ═══════════════════════════════════════════════════════════════════════
      // PAGE 1: Logos, Title, Candidate Info, Institutional Intro & Phase Table
      // ═══════════════════════════════════════════════════════════════════════
      doc.addPage();

      // Header Logos & Branding
      if (sefLogo && fs.existsSync(sefLogo)) {
        doc.image(sefLogo, left, 28, { width: 95 });
      }
      if (savLogo && fs.existsSync(savLogo)) {
        doc.image(savLogo, left + contentWidth - 38, 25, { width: 38 });
      }

      doc.fillColor(colors.navy).font("Helvetica-Bold").fontSize(13).text("SANKARA ACADEMY OF VISION", left, 28, { width: contentWidth, align: "center" });
      doc.fillColor(colors.dark).font("Helvetica").fontSize(8).text("Educational unit of Sankara Eye Foundation, India · Sri Kanchi Kamakoti Medical Trust", left, 44, { width: contentWidth, align: "center" });
      doc.fillColor(colors.lightSlate).font("Helvetica").fontSize(7.5).text("www.sankaraeye.com · radhika@sankaraeye.com", left, 56, { width: contentWidth, align: "center" });
      doc.strokeColor(colors.navy).lineWidth(1.2).moveTo(left, 70).lineTo(left + contentWidth, 70).stroke();

      // Call Letter Banner
      doc.rect(left, 78, contentWidth, 22).fill(colors.navy);
      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(9.5).text(letterTitle, left, 84, { width: contentWidth, align: "center" });

      // Candidate Greeting Box
      doc.rect(left, 108, contentWidth, 38).fill("#f8fafc");
      doc.strokeColor(colors.border).lineWidth(0.6).rect(left, 108, contentWidth, 38).stroke();

      doc.fillColor(colors.navy).font("Helvetica-Bold").fontSize(10.5).text(`Dear Dr. ${cleanName},`, left + 14, 115);
      doc.fillColor(colors.slate).font("Helvetica").fontSize(8.2).text(
        `Subspecialty Stream: ${data.specialization || "Fellowship"}   |   Email: ${data.email}`,
        left + 14, 131
      );

      // Intro Paragraphs (SAV Original Text Verbatim)
      let curY = 154;
      doc.fillColor(colors.dark).font("Helvetica").fontSize(8.4).text(
        "Thank you for your interest in the Fellowship programme at Sankara Eye Foundation, India (www.sankaraeye.com).\n\n" +
        "Sankara Eye Foundation is a group of 14 units across the country with a medical and support team of 3000, we perform over 3 Lakh vision restoring surgeries every year, with over 3 Million Free surgeries performed till date. Training at Sankara is coordinated by the Sankara Academy of Vision.\n\n" +
        "With a combination of state of the art diagnostic and surgical facilities, faculty of national eminence and a large inflow of patients, fellows would benefit from a comprehensive training in their specialty; this would enable them a confidence to practice independently. There is an emphasis during the training towards clinical research apart from the surgical training.\n\n" +
        "Training is offered across various units of Sankara and the same would be communicated to you at the interview. Candidates could also be deputed to other sister units during training to maximize surgical exposure.\n\n" +
        "Postgraduates in Ophthalmology recognized by the Medical Council of India would be eligible for applying for the same.\n\n" +
        "The organization offers an 18-month Cataract and IOL Fellowship (DO candidates for whom it would be 24 months). During this candidate can expect to perform a high volume of surgery based on their competency including techniques of small incision cataract surgery and phacoemulsification.\n\n" +
        "Subspecialty training is offered in Glaucoma, Cornea, Pediatric Ophthalmology, Phaco Refractive, Orbit and Oculoplasty. We would also offer training in Medical Retina. This comprises of 2 parts an initial exposure to cataract and thereafter a subspecialty training as detailed below.",
        left, curY, { width: contentWidth, lineGap: 2.2 }
      );

      // Table of Subspecialty Training Structure (Phase#1 & Phase#2)
      curY = doc.y + 12;
      doc.rect(left, curY, contentWidth, 18).fill(colors.tableHeader);
      doc.strokeColor(colors.border).lineWidth(0.8).rect(left, curY, contentWidth, 18).stroke();

      doc.fillColor(colors.darkNavy).font("Helvetica-Bold").fontSize(8).text("Subspecialty", left + 8, curY + 5);
      doc.fillColor(colors.darkNavy).font("Helvetica-Bold").fontSize(8).text("Phase#1 (IOL) Duration", left + 205, curY + 5);
      doc.fillColor(colors.darkNavy).font("Helvetica-Bold").fontSize(8).text("Phase#2 Speciality", left + 365, curY + 5);

      const tableRows: [string, string, string][] = [
        ["Cataract & IOL", "18 Months", "Not applicable"],
        ["Medical Retina*", "18 months", "Not applicable"],
        ["Vitreo Retina", "Not applicable", "24 months"],
        ["Glaucoma", "6 months", "18 months"],
        ["Pediatric Ophthalmology & Strabismus", "6 months", "18 months"],
        ["Cornea", "6 months", "18 months"],
        ["Phaco Refractive", "6 months", "18 months"],
        ["Oculoplasty", "6 months", "18 months"],
      ];

      curY += 18;
      tableRows.forEach(([spec, p1, p2], idx) => {
        const rowBg = idx % 2 === 0 ? "#ffffff" : "#f8fafc";
        const rowH = 14;
        doc.rect(left, curY, contentWidth, rowH).fill(rowBg);
        doc.strokeColor(colors.border).lineWidth(0.3).rect(left, curY, contentWidth, rowH).stroke();

        doc.fillColor(colors.dark).font("Helvetica-Bold").fontSize(7.5).text(spec, left + 8, curY + 3.5);
        doc.fillColor(colors.slate).font("Helvetica").fontSize(7.5).text(p1, left + 205, curY + 3.5);
        doc.fillColor(colors.navy).font("Helvetica-Bold").fontSize(7.5).text(p2, left + 365, curY + 3.5);
        curY += rowH;
      });

      // Footnote below table
      curY += 5;
      doc.fillColor(colors.lightSlate).font("Helvetica-Oblique").fontSize(7.2).text(
        "*During the speciality phase too, cataract exposure would continue.\n(For DO Candidates phase 1 of the training would be 6 months longer than indicated)",
        left + 8, curY, { width: contentWidth - 16, lineGap: 1.5 }
      );

      // Page 1 Footer
      doc.fillColor(colors.lightSlate).font("Helvetica").fontSize(7).text(
        "Page 1 of 2 · Sankara Academy of Vision Fellowship Admissions",
        left, 792, { width: contentWidth, align: "center" }
      );

      // ═══════════════════════════════════════════════════════════════════════
      // PAGE 2: Selection Assessment, Schedule Box, Credentials & Key Updates
      // ═══════════════════════════════════════════════════════════════════════
      doc.addPage();

      // Top Running Header Page 2
      doc.fillColor(colors.navy).font("Helvetica-Bold").fontSize(10).text("SANKARA ACADEMY OF VISION", left, 28);
      doc.fillColor(colors.lightSlate).font("Helvetica").fontSize(8).text(
        `Interview Call Letter — Dr. ${cleanName}`,
        left, 28, { width: contentWidth, align: "right" }
      );
      doc.strokeColor(colors.border).lineWidth(0.8).moveTo(left, 42).lineTo(left + contentWidth, 42).stroke();

      // Selection Process Intro
      curY = 50;
      doc.fillColor(colors.dark).font("Helvetica").fontSize(8.2).text(
        "The selection process comprises an objective assessment of theoretical knowledge, an OSCE, and a clinical skills evaluation with a panel interview by faculty members.",
        left, curY, { width: contentWidth, lineGap: 1.8 }
      );

      // Candidate's Designated Schedule Card
      curY = doc.y + 10;
      doc.rect(left, curY, contentWidth, 72).fill("#f8fafc");
      doc.strokeColor(colors.navy).lineWidth(1).rect(left, curY, contentWidth, 72).stroke();

      doc.rect(left, curY, contentWidth, 18).fill(colors.navy);
      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(8).text("CANDIDATE DESIGNATED SELECTION & INTERVIEW SCHEDULE", left + 10, curY + 5);

      let sy = curY + 24;
      doc.fillColor(colors.slate).font("Helvetica-Bold").fontSize(7.8).text("DATE & DAY:", left + 12, sy);
      doc.fillColor(colors.navy).font("Helvetica-Bold").fontSize(8.8).text(interviewDate, left + 115, sy);

      sy += 16;
      doc.fillColor(colors.slate).font("Helvetica-Bold").fontSize(7.8).text("REPORTING TIME:", left + 12, sy);
      doc.fillColor(colors.dark).font("Helvetica-Bold").fontSize(8.8).text(reportingTime, left + 115, sy);

      sy += 16;
      doc.fillColor(colors.slate).font("Helvetica-Bold").fontSize(7.8).text("VENUE ADDRESS:", left + 12, sy);
      doc.fillColor(colors.dark).font("Helvetica").fontSize(8).text(venue, left + 115, sy, { width: 380 });

      // Official Master Schedule Table (Exact Dates as Mandated)
      curY += 80;
      doc.rect(left, curY, contentWidth, 18).fill(colors.tableHeader);
      doc.strokeColor(colors.border).lineWidth(0.8).rect(left, curY, contentWidth, 18).stroke();
      doc.fillColor(colors.darkNavy).font("Helvetica-Bold").fontSize(8.2).text("OFFICIAL FELLOWSHIP ENTRANCE, INDUCTION & JOINING SCHEDULE", left + 8, curY + 5);

      curY += 18;
      // Table Header
      doc.rect(left, curY, contentWidth, 15).fill("#eef2f6");
      doc.strokeColor(colors.border).lineWidth(0.5).rect(left, curY, contentWidth, 15).stroke();
      doc.fillColor(colors.darkNavy).font("Helvetica-Bold").fontSize(7.5).text("Dates", left + 8, curY + 4);
      doc.fillColor(colors.darkNavy).font("Helvetica-Bold").fontSize(7.5).text("Event", left + 175, curY + 4);
      doc.fillColor(colors.darkNavy).font("Helvetica-Bold").fontSize(7.5).text("Location", left + 420, curY + 4);

      curY += 15;
      const scheduleRows = [
        { date: "07.12.2026, Monday", event: "Retina Fellowship entrance & selection", loc: "Bengaluru", active: isRetina },
        { date: "08.12.2026, Tuesday", event: "Anterior Segment Fellowship entrance & selection", loc: "Bengaluru", active: !isRetina },
        { date: "07.01.2027 & 08.01.2027\nThursday & Friday", event: "Induction new fellows", loc: "Bengaluru", active: false },
        { date: "11.01.2027, Monday", event: "New Fellows Reporting", loc: "Units", active: false },
      ];

      scheduleRows.forEach((row, idx) => {
        const rowH = row.date.includes("\n") ? 22 : 15;
        const rowBg = row.active ? "#eff6ff" : (idx % 2 === 0 ? "#ffffff" : "#f8fafc");
        doc.rect(left, curY, contentWidth, rowH).fill(rowBg);
        doc.strokeColor(colors.border).lineWidth(0.3).rect(left, curY, contentWidth, rowH).stroke();

        doc.fillColor(row.active ? colors.navy : colors.dark).font(row.active ? "Helvetica-Bold" : "Helvetica").fontSize(7.5).text(row.date, left + 8, curY + 3, { width: 160 });
        doc.fillColor(colors.dark).font("Helvetica").fontSize(7.5).text(row.event, left + 175, curY + (row.date.includes("\n") ? 6 : 3), { width: 235 });
        doc.fillColor(colors.slate).font("Helvetica-Bold").fontSize(7.5).text(row.loc, left + 420, curY + (row.date.includes("\n") ? 6 : 3));

        curY += rowH;
      });

      // Physical Verification & Offer Release Note
      curY += 8;
      doc.fillColor(colors.dark).font("Helvetica").fontSize(8).text(
        `You are requested to carry your educational credentials, a complete CV, one passport-size color photograph, and relevant original certificates for verification at the interview. Selected candidates will be given an offer by close of day on the selection day (${offerDayText}); other candidates in the merit list would be placed on the waiting list.`,
        left, curY, { width: contentWidth, lineGap: 1.8 }
      );

      // Key Updates Box
      curY = doc.y + 10;
      doc.rect(left, curY, contentWidth, 16).fill(colors.tableHeader);
      doc.strokeColor(colors.border).lineWidth(0.8).rect(left, curY, contentWidth, 16).stroke();
      doc.fillColor(colors.darkNavy).font("Helvetica-Bold").fontSize(8).text("KEY UPDATES & MANDATORY REGULATIONS", left + 8, curY + 4);

      const keyUpdates = [
        "Applicants appearing for interviews must have cleared the results of PG (MS/MD) and DNB (Theory & Practical). Candidates appearing for PG exams and awaiting results are not eligible for the interview final selection process.",
        "Applicants under Government bond or Compulsory Rural Service must submit a 'No Objection Certificate' (NOC) during the examination.",
        "All selected fellows must submit an NOC from their State Medical Council within 3 days of accepting the Fellowship Offer, without which joining will not be approved.",
        "Selected Fellows will have to undergo a 2-day mandatory induction program at Bengaluru on 07.01.2027 & 08.01.2027 (Thursday & Friday). A security non-refundable deposit of Rs. 8,850 including GST shall be collected towards this induction program.",
        "The reporting at the selected hospital units shall be on 11.01.2027 (Monday). Fellows would be paid the prescribed stipend for the training duration.",
      ];

      curY += 20;
      keyUpdates.forEach((item, idx) => {
        doc.fillColor(colors.navy).font("Helvetica-Bold").fontSize(7.6).text(`${idx + 1}.`, left + 6, curY);
        doc.fillColor(colors.dark).font("Helvetica").fontSize(7.6).text(item, left + 18, curY, {
          width: contentWidth - 24,
          lineGap: 1.5,
        });
        curY = doc.y + 4.5;
      });

      // Coordinator Clarifications Box
      curY += 6;
      doc.rect(left, curY, contentWidth, 26).fill("#fffbeb");
      doc.strokeColor("#f59e0b").lineWidth(0.8).rect(left, curY, contentWidth, 26).stroke();

      doc.fillColor(colors.accent).font("Helvetica-Bold").fontSize(8.8).text(
        "For clarifications contact Radhika (Course Coordinator) on 9666677505.",
        left, curY + 8, { width: contentWidth, align: "center" }
      );

      // Page 2 Footer
      doc.fillColor(colors.lightSlate).font("Helvetica-Oblique").fontSize(7).text(
        "Page 2 of 2 · Sankara Academy of Vision · Educational unit of Sankara Eye Foundation, India · Sri Kanchi Kamakoti Medical Trust",
        left, 792, { width: contentWidth, align: "center", lineBreak: false }
      );

      doc.end();
    } catch (e) {
      reject(e);
    }
  });
}

// ── 2. Offer Letter PDF Generator (2-Page Official Institutional Format, Large Readable Typography) ──
export async function generateOfferLetterPdf(data: OfferLetterData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: "A4",
        margins: { top: 28, bottom: 20, left: 40, right: 40 },
        bufferPages: true,
        autoFirstPage: false,
      });
      const buffers: Buffer[] = [];

      doc.on("data", (chunk) => buffers.push(chunk));
      doc.on("end", () => resolve(Buffer.concat(buffers)));

      const colors = {
        navy: "#0b4a8f",
        darkNavy: "#062b54",
        dark: "#1e293b",
        slate: "#334155",
        lightSlate: "#64748b",
        border: "#cbd5e1",
        bullet: "#0b4a8f",
      };

      const left = 40;
      const contentWidth = 515;
      const pageBottom = 788;
      const { sefLogo, savLogo } = getLogoPaths();

      const isBlank = Boolean(data.isBlankTemplate);
      const defaultInterviewDate = isRetinaSpecialty(data.specialization) ? "07.12.2026, Monday" : "08.12.2026, Tuesday";
      const interviewDate = isBlank ? "____________________" : (data.interviewDate || defaultInterviewDate);
      const phaseDetails = formatPhaseDurations(data.specialization, data.durationMonths);
      const effectiveDate = isBlank ? "____________________" : (data.effectiveDate || "11.01.2027, Monday");
      const unitDisplay = isBlank ? "Sankara Eye Hospital, ________________________" : formatHospitalUnitDisplay(data.unitName);
      const reportingAuthority = isBlank ? "Dr. _______________________, Chief Medical Officer" : formatReportingAuthority(data.cmoName, data.unitName);
      const specialtyDisplay = isBlank ? "____________________________" : (data.specialization || "Vitreo Retina").trim();

      let stipendNum = 40000;
      if (data.stipendAmount !== undefined && data.stipendAmount !== null && String(data.stipendAmount).trim() !== "") {
        const parsed = Number(String(data.stipendAmount).replace(/[^0-9]/g, ""));
        if (parsed >= 0 && /\d/.test(String(data.stipendAmount))) stipendNum = parsed;
      }
      const stipendWords = data.stipendWords || numberToWordsIndian(stipendNum).replace(/^Rupees\s+/i, "").replace(/\s+Only$/i, "");
      const issueDate = isBlank
        ? "________________________"
        : (data.issuanceDate || new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }));
      const cleanName = isBlank ? "____________________________________" : (cleanDoctorName(data.candidateName) || "Candidate");
      const durationText = isBlank ? "______ Months" : `${phaseDetails.totalMonths} Months`;
      const inductionDates = isBlank
        ? "____________________________________________________"
        : (data.inductionDate || "07.01.2027 & 08.01.2027 (Thursday & Friday) at Bengaluru");

      let curY = 28;
      const addContinuationHeader = () => {
        doc.addPage();
        if (sefLogo && fs.existsSync(sefLogo)) {
          doc.image(sefLogo, left, 22, { width: 72 });
        }
        if (savLogo && fs.existsSync(savLogo)) {
          doc.image(savLogo, left + contentWidth - 28, 19, { width: 28 });
        }
        doc.fillColor(colors.navy).font("Helvetica-Bold").fontSize(11).text("SANKARA ACADEMY OF VISION", left, 22, { width: contentWidth, align: "center" });
        doc.fillColor(colors.lightSlate).font("Helvetica").fontSize(8.2).text(
          `Fellowship Offer Letter — Dr. ${cleanName}${!isBlank && data.candidateCode ? ` (${data.candidateCode})` : ""}`,
          left, 36, { width: contentWidth, align: "center" }
        );
        doc.strokeColor(colors.navy).lineWidth(1.0).moveTo(left, 50).lineTo(left + contentWidth, 50).stroke();
        curY = 64;
      };

      const ensureSpace = (neededHeight: number) => {
        if (curY + neededHeight > pageBottom) {
          addContinuationHeader();
        }
      };

      const renderClause = (num: number, heading: string, body: string) => {
        const textWidth = contentWidth - 22;
        const fullStr = `${heading}: ${body}`;
        const approxH = doc.font("Helvetica").fontSize(9.8).heightOfString(fullStr, { width: textWidth, lineGap: 2.3 }) + 4;
        ensureSpace(approxH);
        doc.fillColor(colors.navy).font("Helvetica-Bold").fontSize(9.8).text(`${num}.`, left + 2, curY, { width: 18 });
        doc.fillColor(colors.darkNavy).font("Helvetica-Bold").fontSize(9.8).text(`${heading}: `, left + 22, curY, {
          width: textWidth,
          lineGap: 2.3,
          continued: true,
        });
        doc.fillColor(colors.dark).font("Helvetica").fontSize(9.8).text(body, {
          width: textWidth,
          lineGap: 2.3,
        });
        curY = doc.y + 6.5;
      };

      // ═══════════════════════════════════════════════════════════════════════
      // PAGE 1: Letterhead, Candidate Details, Opening Offer, Details Table & Section A
      // ═══════════════════════════════════════════════════════════════════════
      doc.addPage();

      // Top Header Logos & Branding (strictly non-overlapping center column between logos)
      if (sefLogo && fs.existsSync(sefLogo)) {
        doc.image(sefLogo, left, 24, { width: 78 });
      }
      if (savLogo && fs.existsSync(savLogo)) {
        doc.image(savLogo, left + contentWidth - 38, 20, { width: 38 });
      }

      const headerCenterX = left + 86;
      const headerCenterW = contentWidth - 86 - 46;
      doc.fillColor(colors.navy).font("Helvetica-Bold").fontSize(14.5).text("SANKARA ACADEMY OF VISION", headerCenterX, 23, { width: headerCenterW, align: "center" });
      doc.fillColor(colors.dark).font("Helvetica").fontSize(8.2).text("Educational unit of Sankara Eye Foundation, India · Sri Kanchi Kamakoti Medical Trust", headerCenterX, 41, { width: headerCenterW, align: "center" });
      doc.fillColor(colors.lightSlate).font("Helvetica").fontSize(8.0).text("www.sankaraeye.com · radhika@sankaraeye.com", headerCenterX, 53, { width: headerCenterW, align: "center" });
      doc.strokeColor(colors.navy).lineWidth(1.4).moveTo(left, 68).lineTo(left + contentWidth, 68).stroke();

      // Ref & Date Top Right
      doc.fillColor(colors.dark).font("Helvetica-Bold").fontSize(9.8).text(`Date: ${issueDate}`, left, 80, { width: contentWidth, align: "right" });
      if (isBlank) {
        doc.fillColor(colors.lightSlate).font("Helvetica-Bold").fontSize(9.0).text("Ref: ________________", left, 95, { width: contentWidth, align: "right" });
      } else if (data.candidateCode) {
        doc.fillColor(colors.lightSlate).font("Helvetica-Bold").fontSize(9.0).text(`Ref: ${data.candidateCode}`, left, 95, { width: contentWidth, align: "right" });
      }

      // Recipient Greeting & Address
      doc.fillColor(colors.navy).font("Helvetica-Bold").fontSize(11.5).text(`Dear Dr. ${cleanName},`, left, 80, { width: 340 });
      if (isBlank) {
        doc.fillColor(colors.slate).font("Helvetica").fontSize(9.4).text(
          "____________________________________________________\n____________________________________________________",
          left, 98, { width: 340, lineGap: 3.5 }
        );
      } else if (data.address) {
        doc.fillColor(colors.slate).font("Helvetica").fontSize(9.4).text(data.address.toUpperCase(), left, 98, { width: 340, lineGap: 2 });
      }

      // Subject Banner Line
      const subY = (isBlank || data.address) ? Math.max(134, doc.y + 12) : 118;
      doc.fillColor(colors.navy).font("Helvetica-Bold").fontSize(11.5).text("Sub: Fellowship Offer Letter", left, subY, {
        width: contentWidth,
        align: "center",
        underline: true,
      });

      // Opening Offer Paragraph
      curY = doc.y + 12;
      doc.fillColor(colors.dark).font("Helvetica").fontSize(10.2).text(
        `This refers to your interview for our Fellowship program on ${interviewDate}. ` +
        `Sankara Academy of Vision, Educational unit of Sankara Eye Foundation, India is pleased to offer you fellowship in ${specialtyDisplay} at ${unitDisplay} for a period of ${durationText} effective ${effectiveDate}. You shall report to duty on ${effectiveDate}.`,
        left, curY, { width: contentWidth, lineGap: 2.8 }
      );

      // ─────────────────────────────────────────────────────────────────
      // Table: Fellowship Appointment & Reporting Details
      // ─────────────────────────────────────────────────────────────────
      curY = doc.y + 14;
      const tableW = contentWidth;
      const headerH = 22;
      doc.rect(left, curY, tableW, headerH).fill(colors.navy);
      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(9.5).text("FELLOWSHIP APPOINTMENT & REPORTING DETAILS", left + 10, curY + 6.5);

      curY += headerH;
      const stipendRowDisplay = isBlank
        ? "Rs _____________/- per month (Rupees _____________________ Only)"
        : `Rs ${stipendNum.toLocaleString("en-IN")}/- per month (${stipendWords} Only)`;
      const apptRows: [string, string, string?][] = [
        ["Selected Doctor", `Dr. ${cleanName}`],
        ["Allocated Subspecialty", specialtyDisplay, colors.navy],
        ["Assigned Hospital Unit", unitDisplay],
        ["Reporting Authority", reportingAuthority],
        ["Tenure & Start Date", `${durationText} (Effective from ${effectiveDate})`],
        ["Monthly Stipend", stipendRowDisplay],
        ["Mandatory Induction", `${inductionDates}`],
      ];

      const col1W = 165;
      const col2W = tableW - col1W;

      apptRows.forEach(([label, val, customCol], idx) => {
        const rowBg = idx % 2 === 0 ? "#ffffff" : "#f8fafc";
        const textFont = customCol ? "Helvetica-Bold" : "Helvetica";
        const valH = doc.font(textFont).fontSize(9.5).heightOfString(val, { width: col2W - 18 });
        const lblH = doc.font("Helvetica-Bold").fontSize(9.5).heightOfString(label, { width: col1W - 18 });
        const rowH = Math.max(22, Math.ceil(Math.max(valH, lblH)) + 10);
        doc.rect(left, curY, tableW, rowH).fill(rowBg);
        doc.strokeColor(colors.border).lineWidth(0.5).rect(left, curY, tableW, rowH).stroke();

        doc.fillColor(colors.slate).font("Helvetica-Bold").fontSize(9.5).text(label, left + 10, curY + 5.5, { width: col1W - 18 });
        doc.fillColor(customCol || colors.dark).font(textFont).fontSize(9.5).text(val, left + col1W, curY + 5.5, { width: col2W - 18 });
        curY += rowH;
      });

      // ─────────────────────────────────────────────────────────────────
      // Section A: Stipend, Deposit, Leave & Core Terms (Bottom half of Page 1)
      // ─────────────────────────────────────────────────────────────────
      curY += 18;
      ensureSpace(34);
      doc.fillColor(colors.navy).font("Helvetica-Bold").fontSize(10.5).text("SECTION A: STIPEND, DEPOSIT, LEAVE & CORE TERMS", left, curY);
      curY = doc.y + 8;

      const sectionAStipendBody = isBlank
        ? "Stipend of Rs _______________/- (Rupees ___________________________ Only) per month subject to income tax and other statutory deductions as applicable."
        : `Stipend of Rs ${stipendNum.toLocaleString("en-IN")}/- (${stipendWords} Only) per month subject to income tax and other statutory deductions as applicable.`;

      const sectionAClauses: [string, string][] = [
        ["Induction Program", `Mandatory two-day induction program scheduled at Sankara Eye Hospital, Bangalore on ${inductionDates}.`],
        ["Monthly Stipend", sectionAStipendBody],
        ["Security Deposit", "Entire first month stipend and 15 days of second & third months' stipend held interest-free and paid back only after successful completion of the fellowship."],
        ["Earned Leave", "Eligible for 1-day earned leave for each completed month of your tenure apart from the declared holidays."],
        ["Appointment & Compliance", "Fellowship Appointment letter with terms and conditions shall be handed over on date of joining duty. Strict adherence to all policies of Sankara Eye Foundation, India."],
      ];

      sectionAClauses.forEach(([heading, body], idx) => {
        renderClause(idx + 1, heading, body);
      });

      // ═══════════════════════════════════════════════════════════════════════
      // PAGE 2: Section B (Hospital Regulations & Documents), Verification & Signature
      // ═══════════════════════════════════════════════════════════════════════
      addContinuationHeader();

      doc.fillColor(colors.navy).font("Helvetica-Bold").fontSize(10.5).text("SECTION B: HOSPITAL REGULATIONS, TRAINING TERMS & MANDATORY DOCUMENTS", left, curY);
      curY = doc.y + 8;

      const sectionBClauses: [string, string][] = [
        ["Reporting CMO", `Report to ${reportingAuthority} at ${unitDisplay}.`],
        ["Deputation", "You may be deputed to other units of Sankara hospitals during your fellowship tenure to maximize clinical and surgical volume."],
        ["Extension of Fellowship", "Extension of Fellowship Course is not possible; in rare cases Dean-SAV may approve then the extension duration shall not be beyond 3 months and it shall be a non-stipendable period."],
        ["Training Cost Reimbursement", "During your fellowship tenure, Sankara Academy of Vision will incur expenses towards your training. In the event that (i) the Fellowship is discontinued by you, or (ii) discontinued by Sankara Academy of Vision for any reason, including disciplinary or performance-related actions, you will be required to reimburse such costs incurred by Sankara Academy of Vision (or any other unit of Sankara Eye Foundation), including all training sessions and accommodation expenses, and this will not be adjustable to on hold stipend or stipend payable in the month."],
        ["External Examinations (ICO/FICO)", "If appearing for any external examinations (e.g., ICO/FICO), you must submit a written application and obtain prior permission from the Unit CMO and Dean SAV. Leave will be considered only upon their approval and discretion."],
        ["Damage to Hospital Property", "In case of any damage to Hospital property, Instruments or Books due to your mishandling or negligence you would have to pay the cost of said instruments or damages accordingly; this shall be taken from your fellowship deposit either partially or collectively."],
        ["SAV Uniform Policy", "As per the SAV Uniform Policy, you must wear the institute-issued apron or your scrubs on all working days while on duty."],
        ["Certification", "Certification of the fellowship would be based on periodic evaluations during and on completion of the training period based on norms which would be communicated."],
        ["Mandatory Documents", "On date of joining bring 3 passport-size color photos with Originals & mandatory photocopies of: 1. MBBS Degree Certificate, 2. DOMS/MS and Dip. NB Certificate, 3. Medical Council Registration Certificate, 4. Medical Fitness Certificate, 5. PAN card, Residential Proof & Age Proof."],
        ["Acceptance Validation", "Validate your acceptance within 3 days on receipt of this letter by sending an email to radhika@sankaraeye.com. No response will invalidate this offer, which would then be offered to the next candidate on the merit list."],
      ];

      sectionBClauses.forEach(([heading, body], idx) => {
        renderClause(idx + 6, heading, body);
      });

      // General Conditions & Verification Clause
      const complianceBody =
        "Your joining shall be subject to clearance of your PG result where applicable or submission of relieving order from previous employment. Due diligence shall be initiated in the first six months of reporting; if there are confirmed unfavorable reports of academic credentials, past experience, banking transactions or social standing, services shall be discontinued with immediate effect. Sankara Eye Foundation, India follows an equal opportunity policy and zero tolerance to harassment (review the grievance redressal policy at induction). Fellowship can be discontinued if found non-conforming to organizational rules, on disciplinary grounds, or for actions maligning the organization's reputation.";

      curY += 6;
      const compH = doc.font("Helvetica").fontSize(9.4).heightOfString(`Conditions & Verification: ${complianceBody}`, { width: contentWidth, lineGap: 2.2 });
      ensureSpace(compH + 8);
      doc.fillColor(colors.darkNavy).font("Helvetica-Bold").fontSize(9.4).text("Conditions & Verification: ", left, curY, {
        width: contentWidth,
        lineGap: 2.2,
        continued: true,
      });
      doc.fillColor(colors.slate).font("Helvetica").fontSize(9.4).text(complianceBody, {
        width: contentWidth,
        lineGap: 2.2,
      });
      curY = doc.y + 12;

      ensureSpace(115);
      doc.fillColor(colors.navy).font("Helvetica-Bold").fontSize(10.2).text(
        "Our journey together will certainly be inspiring, challenging, rewarding and satisfying.",
        left, curY, { width: contentWidth }
      );

      curY = doc.y + 10;
      doc.fillColor(colors.dark).font("Helvetica").fontSize(10).text("Wishing you the very best,", left, curY);

      // Generous wet-ink signature space for Dr. Kaushik Murali after printout (~44pt)
      curY = doc.y + 44;
      doc.fillColor(colors.navy).font("Helvetica-Bold").fontSize(11.5).text("Dr. Kaushik Murali", left, curY);
      curY = doc.y + 2;
      doc.fillColor(colors.dark).font("Helvetica-Bold").fontSize(9.5).text(
        "President\nMedical Administration, Quality & Education\nSankara Eye Foundation, India",
        left, curY, { lineGap: 2.0 }
      );

      // Stamp footer on all buffered pages
      const pageRange = doc.bufferedPageRange();
      for (let i = 0; i < pageRange.count; i++) {
        doc.switchToPage(pageRange.start + i);
        doc.strokeColor(colors.border).lineWidth(0.7).moveTo(left, 804).lineTo(left + contentWidth, 804).stroke();
        doc.fillColor(colors.lightSlate).font("Helvetica-Oblique").fontSize(8.0).text(
          `Page ${i + 1} of ${pageRange.count} · Sankara Academy of Vision · Educational unit of Sankara Eye Foundation, India`,
          left, 810, { width: contentWidth, align: "center", lineBreak: false }
        );
      }

      doc.end();
    } catch (e) {
      reject(e);
    }
  });
}

// ── 3. Official Student List / Candidate Directory PDF Generator (Landscape) ──
export interface StudentDirectoryItem {
  slNo: number;
  candidateCode: string;
  candidateName: string;
  email: string;
  phone?: string | null;
  qualification?: string | null;
  college?: string | null;
  specialization?: string | null;
  status: string;
  unitName?: string | null;
  submittedAt?: string | null;
}

export interface StudentDirectoryPdfData {
  programName?: string;
  academicSession?: string;
  generationDate?: string;
  candidates: StudentDirectoryItem[];
}

export async function generateStudentDirectoryPdf(data: StudentDirectoryPdfData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        margin: 25,
        size: "A4",
        layout: "landscape",
        bufferPages: true,
        autoFirstPage: false,
      });
      const buffers: Buffer[] = [];
      doc.on("data", (chunk) => buffers.push(chunk));
      doc.on("end", () => resolve(Buffer.concat(buffers)));

      const colors = {
        navy: "#0b4a8f",
        darkNavy: "#062b54",
        dark: "#1e293b",
        slate: "#334155",
        lightSlate: "#64748b",
        border: "#cbd5e1",
        cardBg: "#f8fafc",
        accent: "#d97706",
        green: "#166534",
        greenBg: "#dcfce7",
        amber: "#92400e",
        amberBg: "#fef3c7",
        blueBg: "#e0f2fe",
      };

      const left = 25;
      const contentWidth = 792; // 842 - 50
      const { sefLogo, savLogo } = getLogoPaths();
      const session = data.academicSession || "December 2026";
      const programName = data.programName || "Central Fellowship Program";
      const genDate = data.generationDate || new Date().toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });

      const colWidths = {
        sl: 30,
        code: 80,
        name: 145,
        contact: 135,
        qualification: 120,
        stream: 130,
        status: 75,
        unit: 77,
      };

      const renderHeader = (isFirstPage: boolean) => {
        doc.addPage();
        let curY = 20;

        if (isFirstPage) {
          if (sefLogo && fs.existsSync(sefLogo)) {
            doc.image(sefLogo, left, curY, { width: 95 });
          }
          if (savLogo && fs.existsSync(savLogo)) {
            doc.image(savLogo, left + contentWidth - 45, curY - 2, { width: 45 });
          }

          doc.fillColor(colors.navy).font("Helvetica-Bold").fontSize(13).text("SANKARA ACADEMY OF VISION", left, curY, { width: contentWidth, align: "center" });
          doc.fillColor(colors.dark).font("Helvetica").fontSize(7.5).text("Educational unit of Sankara Eye Foundation, India · Sri Kanchi Kamakoti Medical Trust", left, curY + 16, { width: contentWidth, align: "center" });
          doc.fillColor(colors.accent).font("Helvetica-Bold").fontSize(8.5).text(`FELLOWSHIP CANDIDATE DIRECTORY & ADMISSIONS ROSTER — ${session.toUpperCase()}`, left, curY + 27, { width: contentWidth, align: "center" });
          doc.strokeColor(colors.navy).lineWidth(1).moveTo(left, curY + 39).lineTo(left + contentWidth, curY + 39).stroke();

          // Sub banner
          doc.rect(left, curY + 43, contentWidth, 20).fill("#f1f5f9");
          doc.strokeColor(colors.border).lineWidth(0.5).rect(left, curY + 43, contentWidth, 20).stroke();
          doc.fillColor(colors.dark).font("Helvetica-Bold").fontSize(8).text(
            `Program: ${programName}   |   Session: ${session}   |   Total Candidates: ${data.candidates.length}`,
            left + 12, curY + 49
          );
          doc.fillColor(colors.lightSlate).font("Helvetica").fontSize(7.5).text(
            `Generated On: ${genDate} · Sankara Academy of Vision`,
            left + 450, curY + 49, { width: 330, align: "right" }
          );

          curY += 67;
        } else {
          doc.fillColor(colors.navy).font("Helvetica-Bold").fontSize(8.5).text(`SANKARA ACADEMY OF VISION — CANDIDATE DIRECTORY (${session})`, left, curY);
          doc.fillColor(colors.lightSlate).font("Helvetica").fontSize(7.5).text(`Total Candidates: ${data.candidates.length}`, left + contentWidth - 150, curY, { width: 150, align: "right" });
          doc.strokeColor(colors.border).lineWidth(0.5).moveTo(left, curY + 13).lineTo(left + contentWidth, curY + 13).stroke();
          curY += 18;
        }

        // Table Header
        doc.rect(left, curY, contentWidth, 19).fill(colors.navy);
        doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(7.5);

        let colX = left;
        doc.text("#", colX + 2, curY + 5.5, { width: colWidths.sl, align: "center" });
        colX += colWidths.sl;
        doc.text("REG CODE", colX + 6, curY + 5.5, { width: colWidths.code });
        colX += colWidths.code;
        doc.text("CANDIDATE NAME", colX + 6, curY + 5.5, { width: colWidths.name });
        colX += colWidths.name;
        doc.text("CONTACT DETAILS", colX + 6, curY + 5.5, { width: colWidths.contact });
        colX += colWidths.contact;
        doc.text("QUALIFICATION", colX + 6, curY + 5.5, { width: colWidths.qualification });
        colX += colWidths.qualification;
        doc.text("SPECIALIZATION", colX + 6, curY + 5.5, { width: colWidths.stream });
        colX += colWidths.stream;
        doc.text("STATUS", colX + 6, curY + 5.5, { width: colWidths.status, align: "center" });
        colX += colWidths.status;
        doc.text("ALLOCATED UNIT", colX + 6, curY + 5.5, { width: colWidths.unit });

        return curY + 19;
      };

      let curY = renderHeader(true);
      const bottomLimit = 548;

      data.candidates.forEach((c, idx) => {
        const rowHeight = 25;
        if (curY + rowHeight > bottomLimit) {
          curY = renderHeader(false);
        }

        const isEven = idx % 2 === 0;
        doc.rect(left, curY, contentWidth, rowHeight).fill(isEven ? "#ffffff" : "#f8fafc");
        doc.strokeColor(colors.border).lineWidth(0.3).rect(left, curY, contentWidth, rowHeight).stroke();

        let colX = left;
        // Sl No
        doc.fillColor(colors.lightSlate).font("Helvetica-Bold").fontSize(7.5).text(String(c.slNo || idx + 1), colX, curY + 7.5, { width: colWidths.sl, align: "center" });
        colX += colWidths.sl;

        // Reg Code
        doc.fillColor(colors.navy).font("Helvetica-Bold").fontSize(8).text(c.candidateCode || "—", colX + 6, curY + 7.5, { width: colWidths.code - 8 });
        colX += colWidths.code;

        // Candidate Name
        const docName = cleanDoctorName(c.candidateName);
        doc.fillColor(colors.dark).font("Helvetica-Bold").fontSize(8).text(`Dr. ${docName}`, colX + 6, curY + 4, { width: colWidths.name - 8, lineBreak: false });
        if (c.submittedAt) {
          const dtStr = new Date(c.submittedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
          doc.fillColor(colors.lightSlate).font("Helvetica").fontSize(6.5).text(`Applied: ${dtStr}`, colX + 6, curY + 14.5, { width: colWidths.name - 8 });
        }
        colX += colWidths.name;

        // Contact Info
        doc.fillColor(colors.slate).font("Helvetica").fontSize(7).text(c.email || "—", colX + 6, curY + 4, { width: colWidths.contact - 8, lineBreak: false });
        if (c.phone) {
          doc.fillColor(colors.lightSlate).font("Helvetica").fontSize(6.8).text(`Ph: ${c.phone}`, colX + 6, curY + 14, { width: colWidths.contact - 8 });
        }
        colX += colWidths.contact;

        // Qualification & College
        const qualText = [c.qualification, c.college].filter(Boolean).join(" · ") || "MBBS / MS / DNB";
        doc.fillColor(colors.dark).font("Helvetica").fontSize(7.2).text(qualText, colX + 6, curY + 5, { width: colWidths.qualification - 8, height: 17, ellipsis: true });
        colX += colWidths.qualification;

        // Specialization
        const specText = c.specialization || "Ophthalmology Fellowship";
        doc.fillColor(colors.slate).font("Helvetica-Bold").fontSize(7.2).text(specText, colX + 6, curY + 5, { width: colWidths.stream - 8, height: 17, ellipsis: true });
        colX += colWidths.stream;

        // Status Badge
        const stLower = (c.status || "pending").toLowerCase();
        let stLabel = "Pending";
        let stBg = colors.amberBg;
        let stColor = colors.amber;
        if (stLower === "approved" || stLower === "verified" || stLower === "scheduled") {
          stLabel = "Approved";
          stBg = colors.greenBg;
          stColor = colors.green;
        } else if (stLower === "allocated" || stLower === "completed") {
          stLabel = "Allocated";
          stBg = colors.blueBg;
          stColor = colors.navy;
        } else if (stLower === "rejected") {
          stLabel = "Rejected";
          stBg = "#fee2e2";
          stColor = "#991b1b";
        }
        doc.rect(colX + 5, curY + 5.5, colWidths.status - 10, 14).fill(stBg);
        doc.fillColor(stColor).font("Helvetica-Bold").fontSize(6.5).text(stLabel, colX + 5, curY + 9, { width: colWidths.status - 10, align: "center" });
        colX += colWidths.status;

        // Unit
        doc.fillColor(colors.dark).font("Helvetica-Bold").fontSize(7.5).text(c.unitName || "—", colX + 6, curY + 7.5, { width: colWidths.unit - 8 });

        curY += rowHeight;
      });

      // Footers across all pages
      const pages = doc.bufferedPageRange();
      const pageCount = pages.count;
      for (let i = 0; i < pageCount; i++) {
        doc.switchToPage(i);
        doc.strokeColor(colors.border).lineWidth(0.5).moveTo(left, 568).lineTo(left + contentWidth, 568).stroke();
        doc.fillColor(colors.lightSlate).font("Helvetica").fontSize(7).text(
          `Sankara Academy of Vision · Official Admissions Roster · December 2026 Session · Generated on ${genDate}`,
          left, 574, { width: 550 }
        );
        doc.text(`Page ${i + 1} of ${pageCount}`, left + contentWidth - 100, 574, { width: 100, align: "right" });
      }

      doc.end();
    } catch (e) {
      reject(e);
    }
  });
}

