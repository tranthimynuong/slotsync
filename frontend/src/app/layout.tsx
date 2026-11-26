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
      <body>
        <AppProvider>{children}</AppProvider>
      </body>
    </html>
  );
}
