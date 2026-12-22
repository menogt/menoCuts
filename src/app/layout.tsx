import type { Metadata } from "next";
import { Cormorant_Garamond, Inter_Tight, JetBrains_Mono, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";

const cormorant = Cormorant_Garamond({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-cormorant",
  display: "swap",
});

const interTight = Inter_Tight({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
  style: ["normal", "italic"],
  variable: "--font-inter-tight",
  display: "swap",
});

const jakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-jakarta",
  display: "swap",
});

const jetbrains = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-jetbrains",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL("https://menocuts.vercel.app"),
  title: "menoCuts | Browser WebGL2 & AI Video Editor by Meno Pixels Studio",
  description:
    "Clean-room WebGL2 ping-pong video compositor, Dual-Null motion rig, kinetic display typography, AI matting, beat-sync audio engine, and Shadow-Draft AI Director.",
  icons: {
    icon: [{ url: "/brand/menocuts-icon.png", type: "image/png" }],
    apple: "/brand/menocuts-icon.png",
  },
  openGraph: {
    title: "menoCuts | Browser WebGL2 & AI Video Editor",
    description:
      "After Effects & CapCut-class browser video editor built on WebGL2 GLSL shaders, Dual-Null motion curves, AI matting, and beat-synced AMV choreography.",
    images: [
      {
        url: "/brand/menocuts-og.png",
        width: 1200,
        height: 630,
        alt: "menoCuts by Meno Pixels Studio",
      },
    ],
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "menoCuts | Browser WebGL2 & AI Video Editor",
    description:
      "Clean-room WebGL2 GPU video editor with Dual-Null motion rig, kinetic display typography, and AI Director.",
    images: ["/brand/menocuts-og.png"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${cormorant.variable} ${jakarta.variable} ${jetbrains.variable} ${interTight.variable}`}
    >
      <body className="bg-void text-ink antialiased selection:bg-red-brand/30 selection:text-ink">
        <a href="#editor-main" className="skip-link">
          Skip to editor workspace
        </a>
        {children}
      </body>
    </html>
  );
}
