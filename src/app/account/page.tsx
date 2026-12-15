import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import SiteShell, { Card } from "@/components/site/SiteShell";
import {
  clientForSession,
  clientHealth,
  SESSION_COOKIE,
  STATUS_LABEL,
  STEPS,
  stepsFor,
  type HealthLight,
  type StepStatus,
} from "@/lib/clients";
import { supportWhatsapp } from "@/lib/config";

export const dynamic = "force-dynamic";

const BADGE: Record<StepStatus, string> = {
  DONE: "bg-emerald-100 text-emerald-800",
  WAITING_ON_CLIENT: "bg-amber-100 text-amber-900",
  WAITING_ON_US: "bg-sky-100 text-sky-900",
  NOT_STARTED: "bg-zinc-100 text-zinc-600",
};

const LIGHT: Record<HealthLight, { dot: string; label: string }> = {
  green: { dot: "bg-emerald-500", label: "Working" },
  amber: { dot: "bg-amber-500", label: "Needs a look" },
  red: { dot: "bg-red-600", label: "Stopped" },
  grey: { dot: "bg-zinc-400", label: "Not live yet" },
};

function formatDate(d: string | null): string | null {
  if (!d) return null;
  return new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
}

/** The client's home (PRD G4 to G6): setup tracker, plan and price, and a health light after go-live. */
export default async function AccountPage() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const client = await clientForSession(token);
  if (!client) redirect("/account/sign-in");

  const [steps, health] = await Promise.all([stepsFor(client.id), clientHealth(client)]);
  const byStep = new Map(steps.map((s) => [s.step, s]));
  const done = steps.filter((s) => s.status === "DONE").length;
  const next = STEPS.find((d) => byStep.get(d.step)?.status !== "DONE");
  const wa = supportWhatsapp();
  const light = LIGHT[health.light];

  return (
    <SiteShell signedIn>
      <div className="space-y-5">
        <div>
          <p className="text-sm text-zinc-500">{client.business_name} · @{client.instagram_handle}</p>
          <h1 className="text-xl font-semibold">Hi {client.contact_name}</h1>
        </div>

        <Card>
          <div className="flex items-start gap-3">
            <span className={`mt-1.5 h-3 w-3 shrink-0 rounded-full ${light.dot}`} aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-semibold">{light.label}</p>
              <p className="text-sm text-zinc-700">{health.reason}</p>
              {health.light !== "grey" && (
                <p className="text-sm text-zinc-600">
                  Today: {health.today.comments} comments, {health.today.dms} DMs sent, {health.today.clicks} link clicks.
                </p>
              )}
            </div>
          </div>
        </Card>

        <Card>
          <div className="mb-3 flex items-baseline justify-between gap-3">
            <h2 className="font-semibold">Setup</h2>
            <p className="text-sm text-zinc-600">
              {done} of {STEPS.length} done
            </p>
          </div>
          <div className="mb-4 h-2 overflow-hidden rounded-full bg-zinc-100" aria-hidden="true">
            <div className="h-full bg-zinc-900" style={{ width: `${(done / STEPS.length) * 100}%` }} />
          </div>
          {next && (
            <p className="mb-4 rounded-lg bg-zinc-50 p-3 text-sm">
              <span className="font-medium">Next: {next.title}.</span> {next.what}
            </p>
          )}
          <ol className="space-y-3">
            {STEPS.map((d) => {
              const s = byStep.get(d.step);
              const status: StepStatus = s?.status ?? "NOT_STARTED";
              const due = formatDate(s?.due_on ?? null);
              return (
                <li key={d.step} className="rounded-lg border border-zinc-200 p-3">
                  <div className="flex items-start justify-between gap-3">
                    <p className="font-medium">
                      {d.step}. {d.title}
                    </p>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${BADGE[status]}`}>
                      {STATUS_LABEL[status]}
                    </span>
                  </div>
                  {status !== "DONE" && (
                    <div className="mt-1 space-y-1 text-sm text-zinc-700">
                      <p>{d.what}</p>
                      <p className="text-zinc-500">
                        Why: {d.why} Who: {d.who}. Takes about {d.minutes}.
                      </p>
                      {status === "WAITING_ON_US" && due && <p className="text-sky-900">We aim to finish this by {due}.</p>}
                      {s?.note && <p className="text-zinc-600">Note: {s.note}</p>}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </Card>

        <Card>
          <h2 className="mb-2 font-semibold">Your plan</h2>
          <p className="text-sm">Instagram automation</p>
          <p className="text-sm text-zinc-700">
            {client.monthly_price_paise === 0
              ? "Free for now"
              : client.monthly_price_paise !== null
              ? `₹${Math.round(client.monthly_price_paise / 100).toLocaleString("en-IN")} a month`
              : client.price_note ?? "Price agreed on our first call"}
            {client.next_bill_on ? `. Next bill on ${formatDate(client.next_bill_on)}.` : "."}
          </p>
          {client.monthly_price_paise !== null && client.price_note && (
            <p className="text-sm text-zinc-600">{client.price_note}</p>
          )}
        </Card>

        {wa && (
          <a
            href={`https://wa.me/${wa}`}
            className="block w-full rounded-lg border border-zinc-300 bg-white px-4 py-3 text-center font-medium"
          >
            Need help? Message us on WhatsApp
          </a>
        )}
      </div>
    </SiteShell>
  );
}
