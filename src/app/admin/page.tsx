import AdminApp from "@/components/admin/AdminApp";
import { storeEnabled } from "@/lib/config";

export const dynamic = "force-dynamic";

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
  const authError = one(sp.auth_error);
  const connected = one(sp.connected);
  const username = one(sp.ig_username);
  const notice = authError
    ? `Instagram login didn't finish: ${authError.slice(0, 200)}`
    : connected
      ? `Connected${username ? ` as @${username.slice(0, 60)}` : ""}.`
      : null;
  return <AdminApp notice={notice} storeOn={storeEnabled()} />;
}
