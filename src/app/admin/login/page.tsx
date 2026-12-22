import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import AdminLoginForm from "@/components/admin/AdminLoginForm";
import { ADMIN_COOKIE, verifyAdminSession } from "@/lib/admin-session";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin sign-in", robots: { index: false, follow: false } };

export default async function AdminLoginPage() {
  if (await verifyAdminSession((await cookies()).get(ADMIN_COOKIE)?.value)) redirect("/admin");
  return (
    <div className="mx-auto max-w-sm space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-6 sm:mt-10">
      <h1 className="text-lg font-semibold text-white">Admin sign-in</h1>
      <AdminLoginForm />
    </div>
  );
}
