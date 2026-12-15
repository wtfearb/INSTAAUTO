import SiteShell from "@/components/site/SiteShell";
import SignInForm from "@/components/site/SignInForm";

export const dynamic = "force-dynamic";

export default function SignInPage() {
  return (
    <SiteShell>
      <div className="mx-auto max-w-sm space-y-4">
        <h1 className="text-xl font-semibold">Client sign-in</h1>
        <p className="text-sm text-zinc-600">We email you a code. There is no password to remember.</p>
        <SignInForm />
      </div>
    </SiteShell>
  );
}
