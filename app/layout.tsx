import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Flowcode Prospect Review",
  description: "Research a prospect’s public activity and see where Flowcode could help.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return <html lang="en"><body>{children}</body></html>;
}
