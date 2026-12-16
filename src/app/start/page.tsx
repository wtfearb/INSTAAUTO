import SiteShell from "@/components/site/SiteShell";
import StartForm from "@/components/site/StartForm";
import { supportWhatsapp } from "@/lib/config";

export const dynamic = "force-dynamic";

/** Start request (PRD G2). No instant sign-up until Meta App Review is possible (D2). */
export default function StartPage() {
  return (
    <SiteShell>
      <div className="space-y-4">
        <h1 className="text-xl font-semibold">Ask to get started</h1>
        <p className="text-sm text-zinc-600">Takes about 2 minutes. We reply within one working day.</p>
        <StartForm whatsapp={supportWhatsapp()} />
      </div>
    </SiteShell>
  );
}
