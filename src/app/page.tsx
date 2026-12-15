import Link from "next/link";
import SiteShell, { Card } from "@/components/site/SiteShell";
import { STEPS } from "@/lib/clients";
import { listedPrices } from "@/lib/config";

export const dynamic = "force-dynamic";

const QUESTIONS = [
  {
    q: "Is my account safe?",
    a: "DMs go out at a steady pace, well under Instagram's limits, and only to people who commented. You can pause any post at any time.",
  },
  {
    q: "Do you need my password?",
    a: "No. You log in on Instagram's own screen, and Instagram gives us a key that only covers comments and messages. You can remove it from your Instagram settings whenever you like.",
  },
  {
    q: "How fast do buyers get the DM?",
    a: "Usually within a minute or two of commenting. On a very busy post the DMs queue up and go out in order.",
  },
  {
    q: "What if I want to stop?",
    a: "Tell us and we turn it off the same day. Your buyers' details stay yours, and we delete our copy when you ask.",
  },
];

/** INSTAAUTO's public page (PRD G1): what it does, the price, the steps, and the four questions. */
export default function HomePage() {
  const { monthlyInr, setupInr } = listedPrices();
  return (
    <SiteShell>
      <div className="space-y-8">
        <div className="space-y-3">
          <h1 className="text-2xl font-semibold leading-tight">
            Every comment on your post gets a DM with your link, in a minute, without you typing.
          </h1>
          <p className="text-zinc-600">
            For Instagram sellers who take orders by DM. Buyers comment a word like &quot;price&quot; or &quot;link&quot;,
            and INSTAAUTO sends them your website or WhatsApp straight away. We set it up with you and watch it for you.
          </p>
          <Link href="/start" className="inline-block rounded-lg bg-zinc-900 px-5 py-3 font-semibold text-white">
            Ask to get started
          </Link>
        </div>

        <Card>
          <h2 className="mb-2 font-semibold">Price</h2>
          {monthlyInr ? (
            <p>
              <span className="text-xl font-semibold">₹{monthlyInr.toLocaleString("en-IN")}</span> a month
              {setupInr ? <>, plus ₹{setupInr.toLocaleString("en-IN")} once for setup</> : null}. No cut of your sales.
            </p>
          ) : (
            <p>We agree the price with you on a short call before anything starts. No cut of your sales.</p>
          )}
        </Card>

        <Card>
          <h2 className="mb-3 font-semibold">How setup works</h2>
          <ol className="space-y-2 text-sm">
            {STEPS.map((s) => (
              <li key={s.step} className="flex gap-3">
                <span className="w-5 shrink-0 font-semibold">{s.step}.</span>
                <span>
                  <span className="font-medium">{s.title}:</span> {s.what}{" "}
                  <span className="text-zinc-500">({s.minutes})</span>
                </span>
              </li>
            ))}
          </ol>
          <p className="mt-3 text-sm text-zinc-600">You see every step and where it stands once you sign in.</p>
        </Card>

        <div className="space-y-3">
          {QUESTIONS.map((x) => (
            <Card key={x.q}>
              <h3 className="font-semibold">{x.q}</h3>
              <p className="mt-1 text-sm text-zinc-700">{x.a}</p>
            </Card>
          ))}
        </div>
      </div>
    </SiteShell>
  );
}
