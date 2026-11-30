"use client";

import type { CSSProperties } from "react";
import { Cog, Wrench } from "lucide-react";
import type { Employee, Position, Team } from "@/lib/types";
import styles from "./overview.module.css";

export type Zone = {
  position: Position;
  required: number;
  assigned: number;
  people: Employee[];
  teamByEmployee: Map<string, string>;
  teamCounts: Map<string, number>;
  status: "ok" | "danger" | "neutral";
};

type Props = {
  zones: Zone[];
  teams: Team[];
  selected: string;
  onSelect: (id: string) => void;
  motion: boolean;
};

// Phép chiếu isometric: (x, y, z) trong không gian nhà máy -> toạ độ SVG
const point = (x: number, y: number, z = 0) => [400 + (x - y) * 0.86, 74 + (x + y) * 0.43 - z];
const polygon = (vertices: number[][]) => vertices.map(([x, y, z]) => point(x, y, z).join(",")).join(" ");
const vars = (v: Record<string, string | number>) => v as CSSProperties;

const TEAM_COLORS = ["#0759e8", "#16a34a", "#f59e0b", "#8b5cf6"];
const LAMP = { ok: "#22c55e", danger: "#ef4444", neutral: "#94a3b8" } as const;

function Block({ x, y, w, d, h, z = 0, top = "#eef5ff", front = "#b6cbe5", side = "#8ca9ce" }: { x: number; y: number; w: number; d: number; h: number; z?: number; top?: string; front?: string; side?: string }) {
  return (
    <g stroke="#6f91bd" strokeWidth=".55" strokeLinejoin="round">
      <polygon points={polygon([[x, y + d, z + h], [x + w, y + d, z + h], [x + w, y + d, z], [x, y + d, z]])} fill={front} />
      <polygon points={polygon([[x + w, y, z + h], [x + w, y + d, z + h], [x + w, y + d, z], [x + w, y, z]])} fill={side} />
      <polygon points={polygon([[x, y, z + h], [x + w, y, z + h], [x + w, y + d, z + h], [x, y + d, z + h]])} fill={top} />
      <polyline points={polygon([[x, y + d, z + h], [x + w, y + d, z + h], [x + w, y, z + h]])} fill="none" stroke="#ffffff" strokeOpacity=".75" strokeWidth=".8" />
    </g>
  );
}

function Machine({ x, y, lamp, delay }: { x: number; y: number; lamp: string; delay: number }) {
  const [lx, ly] = point(x + 38, y + 6, 56);
  const [bx, by] = point(x + 38, y + 6, 38);
  const [ax, ay] = point(x + 21, y + 14, 38);
  return (
    <g>
      <polygon points={polygon([[x - 2, y - 2, 0], [x + 48, y - 2, 0], [x + 48, y + 34, 0], [x - 2, y + 34, 0]])} fill="#3d659e" opacity=".1" />
      <Block x={x} y={y} w={44} d={30} h={14} top="#e3edf9" front="#a5b9d3" side="#7f9cc2" />
      <Block x={x + 4} y={y + 3} w={36} d={24} h={24} z={14} top="#cfe3ff" front="#2f74e0" side="#1b4fae" />
      <polygon points={polygon([[x + 9, y + 27, 20], [x + 35, y + 27, 20], [x + 35, y + 27, 33], [x + 9, y + 27, 33]])} fill="#d3ecff" stroke="#0f3d91" strokeWidth=".6" />
      <polygon className={styles.windowScan} style={vars({ animationDelay: `${delay}s` })} points={polygon([[x + 9, y + 27, 20], [x + 13, y + 27, 20], [x + 13, y + 27, 33], [x + 9, y + 27, 33]])} fill="#ffffff" opacity=".85" />
      <polygon points={polygon([[x + 4, y + 27, 14], [x + 40, y + 27, 14], [x + 40, y + 27, 16], [x + 4, y + 27, 16]])} fill="#f5b72c" opacity=".9" />
      <g transform={`translate(${ax} ${ay})`}>
        <circle r="3.4" fill="#334e75" />
        <g className={styles.arm} style={vars({ animationDelay: `${delay}s` })}>
          <line x1="0" y1="0" x2="0" y2="-10" stroke="#f0b429" strokeWidth="3" strokeLinecap="round" />
          <line x1="0" y1="-10" x2="8" y2="-14" stroke="#f0b429" strokeWidth="2.4" strokeLinecap="round" />
          <circle cx="8" cy="-14" r="2" fill="#ffffff" stroke="#8a6410" strokeWidth=".6" />
        </g>
      </g>
      <line x1={bx} y1={by} x2={lx} y2={ly} stroke="#516a8a" strokeWidth="1.6" />
      <g className={styles.decorative}>
        <circle className={styles.statusPulse} cx={lx} cy={ly} r="6" fill={lamp} opacity=".35" />
      </g>
      <circle className={styles.lampBlink} style={vars({ animationDelay: `${delay}s` })} cx={lx} cy={ly} r="3.3" fill={lamp} stroke="#ffffff" strokeWidth=".8" />
    </g>
  );
}

function Carton({ x, y, z }: { x: number; y: number; z: number }) {
  return <Block x={x} y={y} w={10} d={9} h={8} z={z} top="#f6dcae" front="#d9ab68" side="#b98a49" />;
}

function Conveyor({ yo }: { yo: number }) {
  const y = 72 + yo;
  const [x1, y1] = point(32, y + 6, 5);
  const [x2, y2] = point(242, y + 6, 5);
  return (
    <g>
      <Block x={30} y={y} w={214} d={12} h={5} top="#566d8e" front="#3f5472" side="#2f425d" />
      <path className={styles.routeFlow} d={`M ${x1} ${y1} L ${x2} ${y2}`} stroke="#a5d3ff" strokeWidth="1.8" strokeDasharray="6 10" strokeLinecap="round" fill="none" />
      {[0, 1, 2].map(i => (
        <g key={i} className={styles.carry} style={vars({ "--len": 190, animationDelay: `${-i * 2.4}s` })}>
          <Carton x={34} y={y + 1.5} z={5} />
        </g>
      ))}
    </g>
  );
}

function Worker({ x, y, color, len, delay, dur }: { x: number; y: number; color: string; len: number; delay: number; dur: number }) {
  const [px, py] = point(x, y, 0);
  return (
    <g transform={`translate(${px} ${py})`}>
      <g className={styles.walker} style={vars({ "--len": len, animationDuration: `${dur}s`, animationDelay: `${delay}s` })}>
        <ellipse cx="0" cy="1" rx="4.6" ry="1.8" fill="#3d659e" opacity=".24" />
        <g className={styles.bob} style={vars({ animationDelay: `${delay}s` })}>
          <rect x="-2.9" y="-9.6" width="5.8" height="9.2" rx="2.4" fill={color} />
          <rect x="-2.9" y="-6.6" width="5.8" height="1.6" fill="#ffe27a" />
          <circle cx="0" cy="-12.6" r="2.8" fill="#f2c6a0" />
          <path d="M -3.1 -12.9 A 3.1 3.1 0 0 1 3.1 -12.9 Z" fill="#ffffff" stroke="#c4d4ea" strokeWidth=".4" />
        </g>
      </g>
    </g>
  );
}

function Cone({ x, y, dir }: { x: number; y: number; dir: 1 | -1 }) {
  return <polygon points={polygon([[x, y + 4, 5], [x + dir * 30, y - 6, 1], [x + dir * 30, y + 22, 1], [x, y + 9, 5]])} fill="#fff4b8" opacity=".38" />;
}

function Agv({ x, y, len, delay, dur, color, dir }: { x: number; y: number; len: number; delay: number; dur: number; color: string; dir: 1 | -1 }) {
  const front = dir > 0 ? x + 24 : x;
  const [lx, ly] = point(front, y + 6.5, 6);
  return (
    <g className={styles.drive} style={vars({ "--len": len, animationDuration: `${dur}s`, animationDelay: `${delay}s` })}>
      <polygon points={polygon([[x - 2, y - 2, 0], [x + 26, y - 2, 0], [x + 26, y + 15, 0], [x - 2, y + 15, 0]])} fill="#35597f" opacity=".2" />
      <Cone x={front} y={y} dir={dir} />
      <Block x={x} y={y} w={24} d={13} h={7} z={2} top="#e9f2ff" front={color} side="#1b4a9a" />
      <Block x={x + 3} y={y + 2} w={13} d={9} h={6} z={9} top="#f6dcae" front="#d9ab68" side="#b98a49" />
      <circle cx={lx} cy={ly} r="1.8" fill="#ffd45a" stroke="#ffffff" strokeWidth=".5" />
    </g>
  );
}

function Truck({ x, y, len, delay, dur }: { x: number; y: number; len: number; delay: number; dur: number }) {
  const wheel = (wx: number, wy: number) => {
    const [px, py] = point(wx, wy, 2.6);
    return <ellipse cx={px} cy={py} rx="3.3" ry="3.8" fill="#26354d" stroke="#0f1b2d" strokeWidth=".5" />;
  };
  return (
    <g className={styles.drive} style={vars({ "--len": len, animationDuration: `${dur}s`, animationDelay: `${delay}s` })}>
      <polygon points={polygon([[x - 2, y - 2, 0], [x + 50, y - 2, 0], [x + 50, y + 18, 0], [x - 2, y + 18, 0]])} fill="#35597f" opacity=".2" />
      <Cone x={x + 48} y={y} dir={1} />
      <Block x={x} y={y} w={34} d={15} h={19} z={4} top="#ffffff" front="#e7eefb" side="#c6d8ef" />
      <polygon points={polygon([[x, y + 15, 11], [x + 34, y + 15, 11], [x + 34, y + 15, 14.5], [x, y + 15, 14.5]])} fill="#0759e8" />
      <Block x={x + 35} y={y + 1} w={12} d={13} h={12} z={4} top="#cfe2ff" front="#0759e8" side="#0b46b8" />
      <polygon points={polygon([[x + 47, y + 3, 11], [x + 47, y + 12, 11], [x + 47, y + 12, 16], [x + 47, y + 3, 16]])} fill="#c4e2ff" />
      {wheel(x + 7, y + 15)}
      {wheel(x + 17, y + 15)}
      {wheel(x + 40, y + 14)}
    </g>
  );
}

function Tree({ x, y, delay }: { x: number; y: number; delay: number }) {
  const [px, py] = point(x, y);
  return (
    <g transform={`translate(${px} ${py})`}>
      <ellipse cx="0" cy="3" rx="10" ry="4" fill="#9db6d0" opacity=".7" />
      <rect x="-2" y="-10" width="4" height="13" fill="#7f95aa" />
      <g className={styles.tree} style={vars({ animationDelay: `${delay}s` })}>
        <ellipse cx="0" cy="-17" rx="11" ry="14" fill="#5fae9f" />
        <ellipse cx="-3.5" cy="-20" rx="5.5" ry="8" fill="#9bd6c5" />
      </g>
    </g>
  );
}

function ZoneScene({ zone, index, teams }: { zone: Zone | undefined; index: number; teams: Team[] }) {
  const yo = index * 211;
  const status = zone?.status ?? "neutral";
  const lamp = LAMP[status];
  const tint = status === "ok" ? "rgba(22,163,74,.11)" : status === "danger" ? "rgba(220,38,38,.10)" : "rgba(116,140,176,.08)";
  const members = zone ? zone.people.map(person => zone.teamByEmployee.get(person.id)) : [];
  const workerCount = Math.min(zone?.assigned ?? 0, 6);
  const colorFor = (i: number) => {
    const t = teams.findIndex(team => team.id === members[i]);
    return t < 0 ? "#94a3b8" : TEAM_COLORS[t % TEAM_COLORS.length];
  };
  return (
    <g>
      <polygon points={polygon([[12, 14 + yo], [250, 14 + yo], [250, 142 + yo], [12, 142 + yo]])} fill="#e1ecf9" stroke="#9db8da" strokeWidth="1" />
      <polygon points={polygon([[12, 14 + yo], [250, 14 + yo], [250, 142 + yo], [12, 142 + yo]])} fill={tint} stroke="#f2b632" strokeWidth="1.3" strokeDasharray="7 5" strokeOpacity=".75" />
      {[0, 1, 2].map(i => <Machine key={i} x={37 + i * 70} y={35 + yo} lamp={lamp} delay={i * 0.5} />)}
      <Conveyor yo={yo} />
      {[0, 1, 2].map(i => <Machine key={i} x={37 + i * 70} y={91 + yo} lamp={lamp} delay={i * 0.5 + 0.25} />)}
      {Array.from({ length: workerCount }, (_, i) => (
        <Worker key={i} x={26 + i * 36} y={131 + yo} color={colorFor(i)} len={24} delay={-i * 1.1} dur={4.2 + i * 0.5} />
      ))}
    </g>
  );
}

function CornerBrackets({ yo }: { yo: number }) {
  const x0 = 12, x1 = 250, y0 = 14 + yo, y1 = 142 + yo, s = 22;
  const corners = [
    [[x0 + s, y0], [x0, y0], [x0, y0 + s]],
    [[x1 - s, y0], [x1, y0], [x1, y0 + s]],
    [[x1, y1 - s], [x1, y1], [x1 - s, y1]],
    [[x0 + s, y1], [x0, y1], [x0, y1 - s]],
  ];
  return (
    <g fill="none" stroke="#0b5be8" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" filter="url(#pinGlow)">
      {corners.map((pts, i) => <polyline key={i} points={polygon(pts)} />)}
    </g>
  );
}

function ZonePin({ zone, index, active, onSelect }: { zone: Zone; index: number; active: boolean; onSelect: (id: string) => void }) {
  const yo = index * 211;
  const [ax, ay] = point(12, 78 + yo, 6);
  const px = ax - 79;
  const py = ay - 15;
  const color = zone.status === "ok" ? "#16a34a" : zone.status === "danger" ? "#dc2626" : "#94a3b8";
  const statusText = zone.required ? (zone.status === "ok" ? "Đủ định biên" : `Thiếu ${zone.required - zone.assigned} người`) : "Chưa có lịch";
  const Icon = zone.position.code === "MAINTENANCE" ? Wrench : Cog;
  return (
    <g className={styles.zone} role="button" tabIndex={0} aria-pressed={active} aria-label={`${zone.position.name}: ${statusText}`} onClick={() => onSelect(zone.position.id)} onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(zone.position.id); } }}>
      <title>{`${zone.position.name} · ${statusText}${zone.required ? ` · ${zone.assigned}/${zone.required}` : ""}`}</title>
      <polygon className={styles.zoneFloor} points={polygon([[12, 14 + yo], [250, 14 + yo], [250, 142 + yo], [12, 142 + yo]])} fill="#2563eb" fillOpacity={active ? 0.14 : 0} stroke="transparent" />
      {active && <polygon className={styles.zoneBorder} points={polygon([[12, 14 + yo], [250, 14 + yo], [250, 142 + yo], [12, 142 + yo]])} fill="none" stroke="#1d72f5" strokeWidth="1.6" strokeOpacity=".7" strokeLinejoin="round" />}
      {active && <CornerBrackets yo={yo} />}
      <path d={`M ${px} ${py - 1} V ${ay} H ${ax}`} fill="none" stroke={active ? "#0b5be8" : "#8aa5c7"} strokeWidth={active ? 1.6 : 1.1} strokeDasharray={active ? undefined : "3 3"} strokeOpacity={active ? .85 : .65} />
      <g transform={`translate(${ax} ${ay})`} className={styles.decorative}>
        {active && <circle className={styles.statusPulse} r="8" fill="none" stroke="#0b5be8" strokeWidth="1.5" />}
        <circle r={active ? 4.2 : 3.2} fill={active ? "#0b5be8" : color} stroke="#ffffff" strokeWidth="1.6" />
      </g>
      <foreignObject x={px - 66} y={py - 40} width="132" height="40" style={{ overflow: "visible" }}>
        <div className={styles.pinWrap}>
          <div className={`${styles.pin} ${active ? styles.pinActive : ""}`}>
            <span className={styles.pinIcon}><Icon size={13} strokeWidth={2.2} /></span>
            <span className={styles.pinBody}>
              <span className={styles.pinTitle}>{zone.position.name}</span>
              <span className={styles.pinSub}><i className={styles.pinDot} style={{ background: active && zone.status === "neutral" ? "#bfdbfe" : color }} />{zone.required ? `${zone.assigned}/${zone.required} nhân sự` : statusText}</span>
            </span>
          </div>
          <div className={`${styles.pinCaret} ${active ? styles.pinCaretActive : ""}`} />
        </div>
      </foreignObject>
    </g>
  );
}

export function FactoryMap({ zones, teams, selected, onSelect, motion }: Props) {
  const [beaconX, beaconY] = point(309, 34, 72);
  return (
    <svg className={`${styles.map} ${motion ? "" : styles.paused}`} viewBox="0 0 800 455" role="group" aria-label="Sơ đồ 3D khu vực sản xuất và tổ được phân công">
      <defs>
        <linearGradient id="floorGrad" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#f8fbff" /><stop offset="1" stopColor="#cddcee" /></linearGradient>
        <filter id="groundShadow" x="-10%" y="-10%" width="120%" height="130%"><feDropShadow dx="0" dy="14" stdDeviation="13" floodColor="#2f5a96" floodOpacity=".2" /></filter>
        <filter id="pinGlow" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="0" stdDeviation="3.5" floodColor="#1d72f5" floodOpacity=".55" /></filter>
      </defs>

      {/* Nền nhà máy có độ dày */}
      <g filter="url(#groundShadow)">
        <polygon points={polygon([[0, 368, 0], [368, 368, 0], [368, 368, -14], [0, 368, -14]])} fill="#9db6d4" />
        <polygon points={polygon([[368, 0, 0], [368, 368, 0], [368, 368, -14], [368, 0, -14]])} fill="#85a1c5" />
        <polygon points={polygon([[0, 0], [368, 0], [368, 368], [0, 368]])} fill="url(#floorGrad)" stroke="#b4c9e2" />
      </g>
      {Array.from({ length: 7 }, (_, i) => (i + 1) * 46).map(v => (
        <g key={v} stroke="#bfd0e6" strokeOpacity=".55" strokeWidth=".6">
          <polyline points={polygon([[v, 0], [v, 368]])} fill="none" />
          <polyline points={polygon([[0, v], [368, v]])} fill="none" />
        </g>
      ))}

      {/* Đường nội bộ */}
      <polygon points={polygon([[0, 157], [368, 157], [368, 210], [0, 210]])} fill="#7f98b8" />
      <polyline points={polygon([[0, 157], [368, 157]])} fill="none" stroke="#f2b632" strokeWidth="1.4" />
      <polyline points={polygon([[0, 210], [368, 210]])} fill="none" stroke="#f2b632" strokeWidth="1.4" />
      <polyline points={polygon([[0, 184], [368, 184]])} fill="none" stroke="#f5f9ff" strokeWidth="1.6" strokeDasharray="10 8" />
      <path className={styles.routeFlow} d={`M ${point(8, 171).join(" ")} L ${point(360, 171).join(" ")}`} stroke="#7cb7ff" strokeWidth="2.4" strokeLinecap="round" strokeDasharray="6 18" fill="none" />
      <path className={styles.routeFlowRev} d={`M ${point(8, 197).join(" ")} L ${point(360, 197).join(" ")}`} stroke="#6fd3c0" strokeWidth="2.4" strokeLinecap="round" strokeDasharray="6 18" fill="none" />

      <ZoneScene zone={zones[0]} index={0} teams={teams} />

      {/* Kho & khu điều hành phía sau */}
      <Block x={282} y={12} w={75} d={123} h={54} top="#f6faff" front="#c3d3e7" side="#9fb8d8" />
      <Block x={298} y={30} w={22} d={70} h={14} z={54} top="#bcd7fd" front="#9ebae1" side="#7699c9" />
      {[0, 1, 2].map(k => <polygon key={k} points={polygon([[290 + k * 23, 135, 0], [307 + k * 23, 135, 0], [307 + k * 23, 135, 22], [290 + k * 23, 135, 22]])} fill="#5f7ba0" stroke="#3f5a80" strokeWidth=".6" />)}
      <g className={styles.decorative}>
        <circle className={styles.statusPulse} cx={beaconX} cy={beaconY} r="6" fill="#ef4444" opacity=".4" />
        <circle className={styles.lampBlink} cx={beaconX} cy={beaconY} r="2.8" fill="#ef4444" stroke="#fff" strokeWidth=".7" />
      </g>

      {/* Phương tiện trên đường nội bộ */}
      <Truck x={-60} y={160} len={380} delay={0} dur={16} />
      <Agv x={-30} y={165} len={400} delay={-8} dur={16} color="#1d65d6" dir={1} />
      <Agv x={400} y={188} len={-420} delay={-3} dur={15} color="#12a38f" dir={-1} />
      <Agv x={400} y={190} len={-420} delay={-10.5} dur={15} color="#1d65d6" dir={-1} />

      <ZoneScene zone={zones[1]} index={1} teams={teams} />

      <Block x={282} y={235} w={75} d={105} h={32} top="#f6faff" front="#c6d6ea" side="#9fb8d8" />
      <Block x={289} y={244} w={60} d={42} h={2} z={32} top="#2c5fc4" front="#1d4aa0" side="#173d86" />
      {[0, 1, 2].map(k => <polygon key={k} points={polygon([[290 + k * 23, 340, 0], [307 + k * 23, 340, 0], [307 + k * 23, 340, 18], [290 + k * 23, 340, 18]])} fill="#5f7ba0" stroke="#3f5a80" strokeWidth=".6" />)}

      {[0, 1, 2, 3].map(i => <Tree key={i} x={275} y={20 + i * 96} delay={-i * 0.9} />)}

      {/* Lớp tương tác: ghim vị trí không gian kiểu FlowDock */}
      {zones.slice(0, 2).map((zone, index) => (
        <ZonePin key={zone.position.id} zone={zone} index={index} active={selected === zone.position.id} onSelect={onSelect} />
      ))}
    </svg>
  );
}
