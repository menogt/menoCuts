import type { Metadata } from "next";
import { Archivo, Caveat_Brush, Cormorant_Garamond, Inter_Tight, JetBrains_Mono, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";

const cormorant = Cormorant_Garamond({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-cormorant",
  display: "swap",
});

/** The wide cut of it draws headlines and numbers in ads. Loaded when the editor starts, not with the page */
const archivo = Archivo({
  subsets: ["latin"],
  axes: ["wdth"],
  style: ["normal", "italic"],
  variable: "--font-archivo",
  display: "swap",
  preload: false,
});

/** Hand-written words in talking videos */
const caveat = Caveat_Brush({
  subsets: ["latin"],
  weight: "400",
  variable: "--font-caveat-brush",
  display: "swap",
  preload: false,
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

const TITLE = "menoCuts | Free video editor in your browser that your AI can use";
const ABOUT =
  "Cut to the beat, add effects, text and moods, and export an MP4. Edit by hand, or connect Claude, ChatGPT or another AI and watch it edit. Nothing to install, and your clips stay on your computer.";

export const metadata: Metadata = {
  metadataBase: new URL("https://app.menopixels.studio"),
  title: TITLE,
  description: ABOUT,
  // The copy on Vercel names this address too, so search engines count both as one page
  alternates: { canonical: "/" },
  icons: {
    icon: [{ url: "/brand/menocuts-icon.png?v=2", type: "image/png" }],
    apple: "/brand/menocuts-icon.png?v=2",
  },
  openGraph: {
    title: TITLE,
    description: ABOUT,
    url: "/",
    siteName: "menoCuts",
    images: [{ url: "/brand/menocuts-og.png?v=2", width: 1200, height: 630, alt: "menoCuts by MenoPixels Studio" }],
    type: "website",
  },
  twitter: { card: "summary_large_image", title: TITLE, description: ABOUT, images: ["/brand/menocuts-og.png?v=2"] },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${cormorant.variable} ${jakarta.variable} ${jetbrains.variable} ${interTight.variable} ${archivo.variable} ${caveat.variable}`}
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
