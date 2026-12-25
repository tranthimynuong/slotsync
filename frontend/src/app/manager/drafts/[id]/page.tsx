"use client";

import { useParams } from "next/navigation";
import { Send } from "lucide-react";
import { hasPermission } from "@/lib/rbac";
import { ErrorPanel, LoadingPanel, Segmented } from "@/components/ui";
import { useDraftDetail } from "./_hooks/useDraftDetail";
import { DraftHeaderBar } from "./_components/DraftHeaderBar";
import { DraftMetricStrip } from "./_components/DraftMetricStrip";
import { DraftAssignmentsPanel } from "./_components/DraftAssignmentsPanel";
import { DraftDiffPanel } from "./_components/DraftDiffPanel";
import { DraftValidatePanel } from "./_components/DraftValidatePanel";
import { CandidateEditorDrawer } from "./_components/CandidateEditorDrawer";

export default function DraftDetailPage() {
  const { id } = useParams<{ id: string }>();
  const vm = useDraftDetail(id);

  if (vm.loading) return <LoadingPanel rows={6} />;
  if (vm.error || !vm.draft) {
    return <ErrorPanel message={vm.error ?? "Không tìm thấy bản nháp"} onRetry={vm.load} />;
  }

  const { draft, validation } = vm;
  const coverageOk = validation ? validation.coverage.complete : draft.shortages.length === 0;
  const notRequestedIds = draft.assignments.filter((a) => a.consent_status === "not_requested").map((a) => a.id);
  const pendingConsentIds = draft.assignments.filter((a) => a.consent_status === "pending").map((a) => a.id);
  const rejectedConsentIds = draft.assignments.filter((a) => a.consent_status === "rejected").map((a) => a.id);
  const canPublish = !!validation?.valid && !draft.stale;
  const canReview = hasPermission(vm.user, "schedule.review");
  const canPublishAction = hasPermission(vm.user, "schedule.publish");

  return (
    <>
      <DraftHeaderBar
        draft={draft}
        algorithm={vm.algorithm}
        onAlgorithmChange={vm.setAlgorithm}
        busy={vm.busy}
        optimizing={vm.optimizing}
        canReview={canReview}
        canPublishAction={canPublishAction}
        onReload={vm.load}
        onOptimize={vm.handleOptimize}
        onValidate={vm.handleValidate}
        onSubmitReview={vm.handleSubmitReview}
        onPublish={vm.handlePublish}
      />

      <DraftMetricStrip
        draft={draft}
        validation={validation}
        coverageOk={coverageOk}
        canPublish={canPublish}
        optimizing={vm.optimizing}
        notRequestedIds={notRequestedIds}
        pendingConsentIds={pendingConsentIds}
        rejectedConsentIds={rejectedConsentIds}
        busy={vm.busy}
        publishBlock={vm.publishBlock}
        onRecreateFromCurrent={vm.handleRecreateFromCurrent}
        onSendConsents={vm.handleSendConsents}
        onReload={vm.load}
      />

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <Segmented
          value={vm.view}
          onChange={vm.setView}
          dark
          options={[
            { value: "assignments", label: "Phân công & Thiếu người" },
            { value: "diff", label: "Đối chiếu thay đổi", count: draft.changes.length },
            { value: "validate", label: "Kiểm tra trước công bố", count: validation?.errors.length ?? 0 },
          ]}
        />

        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          {vm.view === "assignments" && (
            <label
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 7,
                fontSize: 13,
                color: "var(--text-2)",
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={vm.onlyChangedOrShort}
                onChange={(e) => vm.setOnlyChangedOrShort(e.target.checked)}
              />
              Chỉ hiện ca có thay đổi / thiếu người / làm thêm
            </label>
          )}
          {notRequestedIds.length > 0 && (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              disabled={vm.busy}
              onClick={() => vm.handleSendConsents(notRequestedIds)}
            >
              <Send size={14} /> Gửi tất cả yêu cầu làm thêm ({notRequestedIds.length})
            </button>
          )}
        </div>
      </div>

      {vm.view === "assignments" && (
        <DraftAssignmentsPanel
          draft={draft}
          relevantReqs={vm.relevantReqs}
          shiftMap={vm.shiftMap}
          posMap={vm.posMap}
          teamMap={vm.teamMap}
          empMap={vm.empMap}
          rejectedCandidates={vm.rejectedCandidates}
          busy={vm.busy}
          onOpenEditor={vm.openEditor}
          onSendConsents={vm.handleSendConsents}
          onRemoveAssignment={vm.removeAssignment}
        />
      )}

      {vm.view === "diff" && (
        <DraftDiffPanel draft={draft} posMap={vm.posMap} empMap={vm.empMap} teamMap={vm.teamMap} />
      )}

      {vm.view === "validate" && validation && (
        <DraftValidatePanel
          draft={draft}
          validation={validation}
          notRequestedIds={notRequestedIds}
          busy={vm.busy}
          onSendConsents={vm.handleSendConsents}
          onShowAssignments={() => vm.setView("assignments")}
          onOptimize={vm.handleOptimize}
          onReload={vm.load}
          onRecreateFromCurrent={vm.handleRecreateFromCurrent}
        />
      )}

      <CandidateEditorDrawer
        editTarget={vm.editTarget}
        onClose={vm.closeEditor}
        posMap={vm.posMap}
        empMap={vm.empMap}
        teamMap={vm.teamMap}
        weeklyHoursByEmployee={vm.weeklyHoursByEmployee}
        sortedCandidates={vm.sortedCandidates}
        candidateTab={vm.candidateTab}
        onCandidateTabChange={vm.setCandidateTab}
        loadingCandidates={vm.loadingCandidates}
        assignError={vm.assignError}
        busy={vm.busy}
        onApplyCandidate={vm.applyCandidate}
      />
    </>
  );
}
