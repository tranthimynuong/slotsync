"use client";

import React, { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { LoadingPanel } from "@/components/ui";

function LeaveRedirect() {
  const router = useRouter();
  const params = useSearchParams();

  useEffect(() => {
    const next = new URLSearchParams(params.toString());
    next.set("tab", "leave");
    router.replace(`/manager/requests?${next.toString()}`);
  }, [params, router]);

  return <LoadingPanel rows={5} />;
}

export default function ManagerLeaveRedirectPage() {
  return (
    <Suspense fallback={<LoadingPanel rows={5} />}>
      <LeaveRedirect />
    </Suspense>
  );
}
