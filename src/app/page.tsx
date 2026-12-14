import { redirect } from "next/navigation";

/** Temporary: the public storefront replaces this in the next stage. */
export default function HomePage() {
  redirect("/admin");
}
