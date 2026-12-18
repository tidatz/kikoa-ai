import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type ButtonHTMLAttributes, type InputHTMLAttributes, type TextareaHTMLAttributes, type SelectHTMLAttributes } from "react";
import { Loader2, X, CheckCircle2, AlertTriangle, Info } from "lucide-react";
import { api } from "../lib/api";

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

export function Logo({ size = 28, word = true }: { size?: number; word?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden>
        <rect width="64" height="64" rx="14" fill="#0B1840" stroke="#1D2F63" />
        <path d="M20 14v36" stroke="#176BFF" strokeWidth="7" strokeLinecap="round" />
        <path d="M44 14 27 32l17 18" fill="none" stroke="#20D5FF" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {word && <span className="font-display font-semibold tracking-tight text-[17px]">KIKOA<span className="text-cyan"> AI</span></span>}
    </span>
  );
}

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" | "outline" | "danger"; size?: "sm" | "md"; loading?: boolean };
export function Button({ variant = "primary", size = "md", loading, className, children, disabled, ...rest }: BtnProps) {
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={cx(
        "inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap",
        size === "sm" ? "h-8 px-3 text-[13px]" : "h-10 px-4 text-sm",
        variant === "primary" && "bg-blue text-white hover:bg-blue-600",
        variant === "outline" && "border border-line bg-navy-850 text-white hover:border-blue/60",
        variant === "ghost" && "text-muted hover:text-white hover:bg-navy-800",
        variant === "danger" && "bg-bad/15 text-bad border border-bad/30 hover:bg-bad/25",
        className,
      )}
    >
      {loading && <Loader2 className="size-4 animate-spin" />}
      {children}
    </button>
  );
}

export function Card({ className, children, ...rest }: { className?: string; children: ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  return <div {...rest} className={cx("rounded-xl border border-line bg-navy-850/80", className)}>{children}</div>;
}

export function SectionTitle({ title, desc, action }: { title: string; desc?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3 mb-5">
      <div>
        <h1 className="text-xl sm:text-2xl font-semibold">{title}</h1>
        {desc && <p className="text-muted text-sm mt-1 max-w-2xl">{desc}</p>}
      </div>
      {action}
    </div>
  );
}

export function Label({ children, hint }: { children: ReactNode; hint?: string }) {
  return <span className="block text-[13px] font-medium text-white/90 mb-1.5">{children}{hint && <span className="text-subtle font-normal"> · {hint}</span>}</span>;
}
const field = "w-full rounded-lg border border-line bg-navy-950/60 px-3 text-sm text-white placeholder:text-subtle focus:border-blue focus:outline-none";
export const Input = (p: InputHTMLAttributes<HTMLInputElement>) => <input {...p} className={cx(field, "h-10", p.className)} />;
export const Textarea = (p: TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...p} className={cx(field, "py-2.5 min-h-24 resize-y", p.className)} />;
export const Select = (p: SelectHTMLAttributes<HTMLSelectElement>) => <select {...p} className={cx(field, "h-10", p.className)} />;

const TONES: Record<string, string> = {
  ok: "bg-ok/12 text-ok border-ok/30", warn: "bg-warn/12 text-warn border-warn/30", bad: "bg-bad/12 text-bad border-bad/30",
  info: "bg-blue/15 text-[#7FB0FF] border-blue/30", muted: "bg-navy-700/60 text-muted border-line", cyan: "bg-cyan/10 text-cyan border-cyan/30",
};
export function Badge({ tone = "muted", children, dot }: { tone?: keyof typeof TONES; children: ReactNode; dot?: boolean }) {
  return (
    <span className={cx("inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[12px] font-medium", TONES[tone])}>
      {dot && <span className="size-1.5 rounded-full bg-current pulse-dot" />}{children}
    </span>
  );
}

const STATUS_TONE: Record<string, keyof typeof TONES> = {
  draft: "muted", planning: "info", plan_ready: "cyan", building: "info", integrating: "info", testing: "info", fixing: "warn",
  ready_for_review: "ok", published: "ok", failed: "bad", blocked: "warn", queued: "muted", running: "info", succeeded: "ok", cancelled: "muted",
  live: "ok", superseded: "muted", checking: "info", awaiting_approval: "warn", deploying: "info", verifying: "info", rolled_back: "muted",
  active: "ok", provisioning: "info", requested: "warn", disconnected: "muted", pending: "warn", completed: "ok", expired: "muted", voided: "muted",
  connected: "ok", verified: "cyan", pending_dns: "warn", passed: "ok", partial: "warn", skipped: "muted", warning: "warn", approved: "ok", rejected: "bad", consumed: "muted",
  past_due: "warn", invalid: "bad", suspended: "bad", mismatch: "bad", required: "warn", applied: "cyan", created: "muted",
};
const LIVE = new Set(["planning", "building", "integrating", "testing", "fixing", "running", "deploying", "verifying", "checking", "provisioning"]);
export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONE[status] ?? "muted"} dot={LIVE.has(status)}>{status.replace(/_/g, " ")}</Badge>;
}

export function Spinner({ label }: { label?: string }) {
  return <div className="flex items-center gap-2 text-muted text-sm py-6 justify-center"><Loader2 className="size-4 animate-spin" />{label ?? "Loading…"}</div>;
}

export function Empty({ icon, title, desc, action }: { icon?: ReactNode; title: string; desc?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center text-center py-12 px-4">
      {icon && <div className="mb-3 text-subtle">{icon}</div>}
      <p className="font-medium">{title}</p>
      {desc && <p className="text-muted text-sm mt-1 max-w-md">{desc}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

const openDialogs: HTMLDivElement[] = [];
const isTopDialog = (panel: HTMLDivElement) => openDialogs.at(-1) === panel;
function tabbableIn(panel: HTMLDivElement) {
  return [...panel.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, iframe, [tabindex], [contenteditable=true], summary")]
    .filter(el => el.tabIndex >= 0 && !el.matches(":disabled") && !el.closest("[inert], [aria-hidden=true]") &&
      el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible");
}

export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  useLayoutEffect(() => { closeRef.current = onClose; }, [onClose]);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    openDialogs.push(panel);
    const focusFirst = () => (tabbableIn(panel)[0] ?? panel).focus({ preventScroll: true });
    if (!panel.contains(document.activeElement)) focusFirst();
    const onKey = (event: KeyboardEvent) => {
      if (!isTopDialog(panel) || event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        closeRef.current();
      } else if (event.key === "Tab") {
        const items = tabbableIn(panel);
        const first = items[0];
        const last = items.at(-1);
        if (!first || !last) {
          event.preventDefault();
          panel.focus({ preventScroll: true });
        } else if (!items.some(el => el === document.activeElement) ||
          (event.shiftKey ? document.activeElement === first : document.activeElement === last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
    };
    const onFocus = (event: FocusEvent) => {
      if (isTopDialog(panel) && event.target instanceof Node && !panel.contains(event.target)) focusFirst();
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("focusin", onFocus);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", onFocus);
      const wasTop = isTopDialog(panel);
      const index = openDialogs.indexOf(panel);
      if (index >= 0) openDialogs.splice(index, 1);
      if (!wasTop) return;
      const next = openDialogs.at(-1);
      if (opener?.isConnected && !panel.contains(opener) && (!next || next.contains(opener))) {
        opener.focus({ preventScroll: true });
      }
      if (next && !next.contains(document.activeElement)) (tabbableIn(next)[0] ?? next).focus({ preventScroll: true });
    };
  }, [open]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-navy-950/80 backdrop-blur-sm p-0 sm:p-4" onMouseDown={onClose}>
      <div ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onMouseDown={(e) => e.stopPropagation()}
        className={cx("fade-in w-full min-w-0 max-h-[92vh] supports-[height:100dvh]:max-h-[92dvh] overflow-y-auto scroll-thin rounded-t-2xl sm:rounded-2xl border border-line bg-navy-850 p-5 sm:p-6", wide ? "sm:max-w-3xl" : "sm:max-w-lg")}>
        <div className="flex items-start justify-between gap-3 mb-4">
          <h2 id={titleId} className="min-w-0 break-words text-lg font-semibold">{title}</h2>
          <button type="button" onClick={onClose} className="grid size-11 shrink-0 place-items-center rounded-md text-muted hover:text-white focus-visible:ring-2 focus-visible:ring-cyan" aria-label="Close"><X className="size-5" aria-hidden="true" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange, className }: { tabs: { id: T; label: ReactNode }[]; value: T; onChange: (v: T) => void; className?: string }) {
  return (
    <div role="tablist" className={cx("flex gap-1 overflow-x-auto scroll-thin border-b border-line", className)}>
      {tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={value === t.id} onClick={() => onChange(t.id)}
          className={cx("px-3 py-2 text-[13px] font-medium whitespace-nowrap border-b-2 -mb-px transition-colors", value === t.id ? "border-cyan text-white" : "border-transparent text-muted hover:text-white")}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <Card className="p-4">
      <p className="text-[12px] uppercase tracking-wider text-subtle">{label}</p>
      <p className="mt-1.5 font-display text-2xl font-semibold">{value}</p>
      {sub && <p className="text-[12px] text-muted mt-1">{sub}</p>}
    </Card>
  );
}

export function Notice({ tone = "info", children }: { tone?: "info" | "warn" | "bad" | "ok"; children: ReactNode }) {
  const Icon = tone === "ok" ? CheckCircle2 : tone === "info" ? Info : AlertTriangle;
  return (
    <div className={cx("flex gap-2.5 rounded-lg border px-3.5 py-3 text-[13px] leading-relaxed", TONES[tone])}>
      <Icon className="size-4 shrink-0 mt-0.5" /><div className="text-white/85">{children}</div>
    </div>
  );
}

/* ---------------------------------------------------------------- toasts */

type Toast = { id: number; tone: "ok" | "bad" | "info"; text: string };
const ToastCtx = createContext<(tone: Toast["tone"], text: string) => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((tone: Toast["tone"], text: string) => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x, { id, tone, text }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), 5000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="fixed bottom-4 right-4 left-4 sm:left-auto z-[60] flex flex-col gap-2 sm:w-96" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={cx("fade-in rounded-lg border px-4 py-3 text-sm shadow-xl bg-navy-800", t.tone === "ok" ? "border-ok/40" : t.tone === "bad" ? "border-bad/40" : "border-blue/40")}>{t.text}</div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

/* ---------------------------------------------------------------- data hook */

export function useApi<T = any>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!path);
  const load = useCallback(async () => {
    if (!path) return;
    setLoading(true);
    try { setData(await api.get<T>(path)); setError(null); } catch (e) { setError((e as Error).message); } finally { setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ...deps]);
  useEffect(() => { load(); }, [load]);
  return { data, error, loading, reload: load, setData };
}

export function ErrorNote({ error }: { error: string | null }) {
  return error ? <Notice tone="bad">{error}</Notice> : null;
}
