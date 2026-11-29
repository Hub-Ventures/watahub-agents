import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'WhatsApp agent on Watahub' }

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
