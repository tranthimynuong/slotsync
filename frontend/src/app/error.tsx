"use client";

import { ErrorPanel } from "@/components/ui";

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div style={{ padding: 24 }}>
      <ErrorPanel message="Không thể hiển thị trang. Vui lòng thử tải lại." onRetry={reset} />
    </div>
  );
}
