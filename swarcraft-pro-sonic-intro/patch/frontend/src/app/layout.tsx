import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "SwarCraft Pro — Indian Music Remix Studio",
  description:
    "A multitrack Indian music remix workstation for vocal layers, instrument swaps, stem editing and DJ-style arrangements.",
  applicationName: "SwarCraft Pro",
  icons: { icon: "/favicon.svg" },
};

export const viewport: Viewport = {
  themeColor: "#000000",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
