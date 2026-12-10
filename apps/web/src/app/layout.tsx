import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "DocChat — ask your documents",
  description: "Upload your documents and get answers you can verify.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="h-full bg-stone-50 text-stone-900">{children}</body>
    </html>
  );
}
