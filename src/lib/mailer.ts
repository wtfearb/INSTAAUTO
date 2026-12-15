import { query } from "@/db/client";
import { mailMode } from "@/lib/config";

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

/**
 * Sends one plain-text email. "log" mode (local tests) writes it to email_outbox. "ses" is the
 * production route on AWS and is wired up in Stage B, once the AWS account exists (PRD P5).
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
  throw new Error("MAIL_MODE=ses is not connected yet");
}
