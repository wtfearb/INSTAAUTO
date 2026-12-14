"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Re-checks the order every few seconds while payment confirmation is on its way (about 2 minutes). */
export default function AutoRefresh({ everyMs = 4000, maxTries = 30 }: { everyMs?: number; maxTries?: number }) {
  const router = useRouter();
  useEffect(() => {
    let n = 0;
    const id = setInterval(() => {
      n += 1;
      if (n > maxTries) return clearInterval(id);
      router.refresh();
    }, everyMs);
    return () => clearInterval(id);
  }, [router, everyMs, maxTries]);
  return null;
}
