import { Router, Request, Response, NextFunction } from "express";
import { db, emailSettingsTable } from "@workspace/db";
import { requireAuth } from "../middleware/auth";
import { eq } from "drizzle-orm";
import nodemailer from "nodemailer";

const router = Router();

export const ALLOWED_SMTP_ADMIN_EMAILS = new Set([
  "prabhanjan@sankaraeye.com",
  "saravanan@sankaraeye.com",
]);

export function requireSmtpAccess(req: Request, res: Response, next: NextFunction) {
  const email = (req.user?.email ?? "").trim().toLowerCase();
  if (!req.user || !ALLOWED_SMTP_ADMIN_EMAILS.has(email)) {
    res.status(403).json({
      error: "Access restricted: Only Prabhanjan and Saravanan can view or update SMTP settings.",
    });
    return;
  }
  next();
}

// Get settings
router.get("/settings/email", requireAuth, requireSmtpAccess, async (_req, res) => {
  const [settings] = await db.select().from(emailSettingsTable).limit(1);
  if (!settings) {
    // Return canonical Zoho SMTP defaults if not configured yet
    return res.json({
      enabled: true,
      host: "smtp.zoho.com",
      port: "465",
      user: "is.support@sankaraeye.com",
      pass: "3fKebcsUWLWr",
      useSsl: true,
      fromName: "Sankara Academy of Vision",
      fromEmail: "is.support@sankaraeye.com"
    });
  }
  res.json(settings);
});

// Update settings
router.patch("/settings/email", requireAuth, requireSmtpAccess, async (req, res) => {
  const body = req.body ?? {};
  const payload: Record<string, any> = {};

  if (typeof body.enabled === "boolean") payload.enabled = body.enabled;
  if (typeof body.host === "string") payload.host = body.host.trim();
  if (body.port !== undefined && body.port !== null && String(body.port).trim() !== "") {
    const parsedPort = Number(body.port);
    if (!Number.isFinite(parsedPort) || parsedPort <= 0) {
      return res.status(400).json({ error: "Invalid SMTP port" });
    }
    payload.port = String(parsedPort);
  }
  if (typeof body.user === "string") payload.user = body.user.trim();
  if (typeof body.pass === "string" && body.pass.trim().length > 0) {
    payload.pass = body.pass.trim();
  }
  if (typeof body.useSsl === "boolean") payload.useSsl = body.useSsl;
  if (typeof body.fromName === "string") payload.fromName = body.fromName.trim();
  if (typeof body.fromEmail === "string") payload.fromEmail = body.fromEmail.trim();
  if (typeof body.googleDocsTemplateId === "string") {
    payload.googleDocsTemplateId = body.googleDocsTemplateId.trim();
  }
  if (typeof body.googleServiceAccountJson === "string") {
    payload.googleServiceAccountJson = body.googleServiceAccountJson;
  }

  const [existing] = await db.select().from(emailSettingsTable).limit(1);

  if (existing) {
    const [updated] = await db.update(emailSettingsTable).set({
      ...payload, updatedAt: new Date()
    }).where(eq(emailSettingsTable.id, existing.id)).returning();
    res.json(updated);
  } else {
    const [inserted] = await db.insert(emailSettingsTable).values({
      ...payload
    }).returning();
    res.json(inserted);
  }
});

// Test settings
router.post("/settings/email/test", requireAuth, requireSmtpAccess, async (req, res) => {
  const { to, host, port, user, pass, useSsl, fromName, fromEmail } = req.body ?? {};
  if (!to || typeof to !== "string" || !to.trim()) {
    return res.status(400).json({ error: "Recipient email is required" });
  }

  const [settings] = await db.select().from(emailSettingsTable).limit(1);

  const effectiveHost = (typeof host === "string" && host.trim()) || settings?.host || "";
  const effectivePort = Number(port ?? settings?.port ?? 465);
  const effectiveUser = (typeof user === "string" && user.trim()) || settings?.user || "";
  const effectivePass = (typeof pass === "string" && pass.trim()) || settings?.pass || "";
  const effectiveUseSsl =
    typeof useSsl === "boolean" ? useSsl : (settings?.useSsl ?? effectivePort === 465);
  const effectiveFromName =
    (typeof fromName === "string" && fromName.trim()) || settings?.fromName || "Sankara Academy of Vision";
  const effectiveFromEmail =
    (typeof fromEmail === "string" && fromEmail.trim()) || settings?.fromEmail || effectiveUser;

  if (!effectiveHost || !effectiveUser || !effectivePass) {
    return res.status(400).json({ error: "SMTP settings not fully configured yet" });
  }

  try {
    const transporter = nodemailer.createTransport({
      host: effectiveHost,
      port: effectivePort,
      secure: effectiveUseSsl || effectivePort === 465,
      auth: { user: effectiveUser, pass: effectivePass },
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 30000,
    });

    await transporter.verify();

    await transporter.sendMail({
      from: `"${effectiveFromName}" <${effectiveFromEmail}>`,
      to: to.trim(),
      subject: "Test Email from Sankara Academy",
      text: "This is a test email to verify your SMTP configuration is working correctly.",
      html: "<p>This is a test email to verify your SMTP configuration is working correctly.</p>"
    });

    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || "Failed to send test email" });
  }
});

export default router;
