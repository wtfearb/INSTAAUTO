import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: process.env.STORE_NAME || "Store",
  description: process.env.STORE_TAGLINE || "Shop directly from Instagram.",
};

/** Bare shell: the storefront and the admin each bring their own header. */
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
