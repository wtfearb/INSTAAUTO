import { query } from "@/db/client";
import { env, mailFrom, mailMode, resendApiBase } from "@/lib/config";

export interface Mail {
  to: string;
  subject: string;
  text: string;
  /** Optional reply-to address, such as the owner's own inbox. */
  replyTo?: string;
  /** Resend keeps one send per key for 24 hours, so a retry can't send twice. */
  idempotencyKey?: string;
}

/**
 * Sends one plain-text email.
 * - "resend": Resend's REST API (POST /emails with a bearer key).
 * - "log": writes to email_outbox (local tests, or production before mail is set up).
 * - "ses": the AWS route for later; not connected yet.
 * Throws on failure; callers decide whether a failed email should stop what they were doing.
 */
export async function sendMail(mail: Mail): Promise<void> {
  const mode = mailMode();
  if (mode === "log") {
    await query(`INSERT INTO email_outbox (to_email, subject, body) VALUES ($1, $2, $3)`, [
      mail.to,
      mail.subject,
      mail.text,
    ]);
    return;
  }
  if (mode === "resend") {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    try {
      const res = await fetch(`${resendApiBase()}/emails`, {
        method: "POST",
        signal: ctrl.signal,
        headers: {
          Authorization: `Bearer ${env("RESEND_API_KEY")}`,
          "Content-Type": "application/json",
          ...(mail.idempotencyKey ? { "Idempotency-Key": mail.idempotencyKey.slice(0, 256) } : {}),
        },
        body: JSON.stringify({
          from: mailFrom(),
          to: [mail.to],
          subject: mail.subject,
          text: mail.text,
          ...(mail.replyTo ? { reply_to: [mail.replyTo] } : {}),
        }),
      });
      if (!res.ok) {
        // Resend's error body names the problem (for example an unverified domain); never the key.
        const detail = await res.text().catch(() => "");
        throw new Error(`Resend refused the email (${res.status}): ${detail.slice(0, 200)}`);
      }
      return;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error("MAIL_MODE=ses is not connected yet");
}
