import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Blink Studio — Local Pocket Printer",
  description: "Draw, upload, preview, and print to your HelloBlink printer without the vendor app.",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        {children}
      {/* impeccable-live-start */}
<script src="http://localhost:8400/live.js?token=d659a271-118f-4a4d-83d0-f0202e568f3f"></script>
{/* impeccable-live-end */}
</body>
    </html>
  );
}
