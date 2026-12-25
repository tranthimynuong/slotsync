"use client";

import { ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui";
import type { Position } from "@/lib/types";

interface PositionsTabProps {
  positions: Position[];
}

export function PositionsTab({ positions }: PositionsTabProps) {
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Danh mục vị trí chuyên môn</h2>
          <p className="panel-sub">
            {positions.length} vị trí chuẩn của dây chuyền 24/7 và chứng nhận chuyên môn bắt buộc.
          </p>
        </div>
      </div>
      {positions.map((p) => (
        <div key={p.id} className="panel-row">
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span className="mono" style={{ fontWeight: 700, fontSize: 12.5 }}>
                {p.code}
              </span>
              <strong>{p.name}</strong>
            </div>
            <p style={{ fontSize: 13, color: "var(--text-2)", marginTop: 2 }}>
              {p.description || "Vị trí sản xuất"}
            </p>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {p.required_certs.map((c) => (
              <Badge key={c} tone="accent">
                <ShieldCheck size={12} /> {c}
              </Badge>
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}
