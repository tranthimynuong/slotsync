"use client";

import { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { LoadingPanel } from "@/components/ui";

function ScheduleRedirect() {
  const router = useRouter();
  const params = useSearchParams();

  useEffect(() => {
    const next = new URLSearchParams(params.toString());
    if (!next.get("view")) next.set("view", "week");
    router.replace(`/manager/scheduling?${next.toString()}`);
  }, [router, params]);

  return <LoadingPanel rows={3} />;
}

export default function ManagerScheduleRedirectPage() {
  return (
    <Suspense fallback={<LoadingPanel rows={3} />}>
      <ScheduleRedirect />
    </Suspense>
  );
}
