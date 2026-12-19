import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Cutmark",
  description: "Split, trim, color grade, and export video right in your browser.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
