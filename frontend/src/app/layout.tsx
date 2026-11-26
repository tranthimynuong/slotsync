import type { Metadata } from "next";
import "./globals.css";
import { AppProvider } from "@/lib/auth";

export const metadata: Metadata = {
  title: "SlotSync — Lập lịch và tái lập lịch ca 24/7",
  description: "Hệ thống tối ưu và tái lập lịch ca làm việc cho bộ phận sản xuất 24/7.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="vi">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>
        <AppProvider>{children}</AppProvider>
      </body>
    </html>
  );
}
