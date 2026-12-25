"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertCircle, ArrowRight, CalendarClock, Check, ChevronDown, Eye, EyeOff, Factory, Loader2, Lock, Mail, ShieldCheck, Users, Wrench } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { ApiError } from "@/lib/api";
import { defaultRouteForUser } from "@/lib/rbac";
import { BrandLogo } from "@/components/BrandLogo";
import { DEMO_ACCOUNTS, DEMO_ACCOUNTS_ENABLED, DEMO_PASSWORD } from "@/lib/demoAccounts";
import type { CoreRole } from "@/lib/types";
import styles from "./login.module.css";

const DEMO_ICONS: Record<CoreRole, typeof ShieldCheck> = {
  admin: ShieldCheck,
  manager: CalendarClock,
  team_lead: Factory,
  hr: Users,
  employee: Wrench,
};

const DEMO_USERS = DEMO_ACCOUNTS.map((acc) => ({
  email: acc.email,
  role: acc.shortLabel,
  code: acc.code,
  icon: DEMO_ICONS[acc.role],
}));

export default function LoginPage() {
  const router = useRouter();
  const { user, loading, expiredMessage, clearExpired, login } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && user) router.replace(defaultRouteForUser(user));
  }, [user, loading, router]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setError(null); clearExpired(); setSubmitting(true);
    try {
      const me = await login(email.trim(), password);
      router.replace(defaultRouteForUser(me));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Không thể đăng nhập. Vui lòng thử lại.");
    } finally { setSubmitting(false); }
  }

  return (
    <main className={styles.page}>
      <section className={styles.glassCard} aria-label="Biểu mẫu đăng nhập">
        <header className={styles.brand}>
          <BrandLogo size={38} />
          <div>
            <strong>SlotSync</strong>
            <span>Factory Control Center</span>
          </div>
        </header>

        <div className={styles.formContent}>
          <span className={styles.eyebrow}><span /> KHÔNG GIAN LÀM VIỆC</span>
          <h1>Chào mừng<br />trở lại.</h1>
          <p className={styles.intro}>Đăng nhập để quản lý lịch làm việc và kết nối với đội ngũ của bạn.</p>

          {(error || expiredMessage) && (
            <div className={`banner ${error ? "banner--danger" : "banner--warn"} ${styles.alert}`} role="alert">
              <AlertCircle size={18} />
              <span>{error || expiredMessage}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className={styles.form}>
            <label className={styles.label} htmlFor="login-email">Địa chỉ email</label>
            <div className={styles.inputWrap}>
              <Mail size={17} />
              <input
                id="login-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="ten@slotsync.vn"
                autoComplete="username"
                required
              />
            </div>

            <label className={styles.label} htmlFor="login-password">Mật khẩu</label>
            <div className={styles.inputWrap}>
              <Lock size={17} />
              <input
                id="login-password"
                type={visible ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Nhập mật khẩu"
                autoComplete="current-password"
                required
              />
              <button
                className={styles.reveal}
                type="button"
                aria-label={visible ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
                onClick={() => setVisible((v) => !v)}
              >
                {visible ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>

            <button type="submit" className={`btn btn--primary ${styles.submit}`} disabled={submitting}>
              <span>{submitting ? "Đang đăng nhập…" : "Đăng nhập"}</span>
              {submitting ? <Loader2 size={17} className="spin" /> : <ArrowRight size={17} />}
            </button>
          </form>

          {DEMO_ACCOUNTS_ENABLED && (
            <details className={styles.demo}>
              <summary><span>Chọn nhanh tài khoản demo</span><ChevronDown size={16} /></summary>
              <div className={styles.roles}>
                {DEMO_USERS.map(({ email: account, role, code, icon: Icon }) => (
                  <button
                    type="button"
                    key={account}
                    title={`${role} (${code})`}
                    className={email === account ? styles.roleActive : styles.role}
                    onClick={() => {
                      setEmail(account);
                      setPassword(DEMO_PASSWORD);
                      setError(null);
                    }}
                  >
                    <Icon size={16} />
                    <span className={styles.roleText}>{role}</span>
                    {email === account && <Check size={14} style={{ marginLeft: "auto" }} />}
                  </button>
                ))}
              </div>
            </details>
          )}
        </div>

        <footer className={styles.footer}>
          <span>© SlotSync</span>
          <Link href="/privacy" style={{ color: "inherit", textDecoration: "underline", fontSize: "inherit" }}>
            Chính sách bảo vệ dữ liệu cá nhân
          </Link>
          <span><ShieldCheck size={13} /> Hệ thống lập lịch nhân sự</span>
        </footer>
      </section>

      <aside className={styles.heroHeadline} aria-label="Thông điệp SlotSync">
        <h2>Mỗi ca làm việc.<br />Một nhịp vận hành.</h2>
        <p>Điều phối nhân sự thông minh cho nhà máy Việt.</p>
      </aside>
    </main>
  );
}
