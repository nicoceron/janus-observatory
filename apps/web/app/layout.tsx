import type { Metadata, Viewport } from 'next';
import { Hanken_Grotesk } from 'next/font/google';
import localFont from 'next/font/local';
import type { ReactNode } from 'react';

import { MotionPreference } from './components/MotionPreference';
import { OperationalTelemetry } from './components/OperationalTelemetry';
import { siteDescription, siteOrigin } from '../lib/site';
import './globals.css';

// Text and interface: a quiet, open grotesque that stays legible at small sizes.
const body = Hanken_Grotesk({
  subsets: ['latin'],
  variable: '--font-body',
  display: 'swap',
});

// Titles: Nostromo Bold, a wide unicase display face, so every title reads in capitals. It ships
// as one Latin subset (Decision 037). The single bold cut answers every weight, and size-adjust
// shrinks it to sit with the text. Its fallback in globals.css is sized to match.
const nostromo = localFont({
  src: './fonts/nostromo-bold-latin.woff2',
  variable: '--font-display',
  weight: '100 900',
  style: 'normal',
  display: 'swap',
  adjustFontFallback: false,
  fallback: ['Janus Display Fallback', 'Arial', 'sans-serif'],
  declarations: [{ prop: 'size-adjust', value: '70%' }],
});

export const metadata: Metadata = {
  metadataBase: new URL(siteOrigin),
  applicationName: 'Janus Observatory',
  title: {
    default: 'Janus Observatory',
    template: '%s · Janus Observatory',
  },
  description: siteDescription,
  authors: [
    { name: 'Janus Observatory', url: 'https://github.com/BlueMarbleSpace/janus-observatory' },
  ],
  creator: 'Janus Observatory',
  publisher: 'Janus Observatory',
  category: 'science',
  keywords: [
    'Project Janus',
    'astrobiology',
    'technosignatures',
    'SETI',
    'future scenarios',
    'scientific visualization',
  ],
  referrer: 'origin-when-cross-origin',
  formatDetection: { address: false, email: false, telephone: false },
  openGraph: {
    type: 'website',
    locale: 'en_US',
    siteName: 'Janus Observatory',
    title: 'Janus Observatory · Ten futures, one question',
    description: siteDescription,
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Janus Observatory · Ten futures, one question',
    description: siteDescription,
  },
};

export const viewport: Viewport = {
  colorScheme: 'dark light',
  themeColor: '#07100e',
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en" data-scroll-behavior="smooth" suppressHydrationWarning>
      <head>
        <link rel="describedby" href={`${siteOrigin}/llms.txt`} type="text/markdown" />
      </head>
      <body className={`${body.variable} ${nostromo.variable}`}>
        {children}
        <MotionPreference />
        <OperationalTelemetry />
      </body>
    </html>
  );
}
