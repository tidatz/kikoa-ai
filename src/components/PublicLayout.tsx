import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Menu, X } from "lucide-react";
import { Logo } from "./ui";
import { useAuth } from "../lib/auth";

/** Top bar for public pages: logo left, one menu button right (as in the brand artwork). */
export function SiteHeader() {
  const { signedIn } = useAuth();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open]);
  const links: [string, string][] = signedIn
    ? [["/app", "Open Studio"], ["/app/templates", "Templates"], ["/pricing", "Pricing"]]
    : [["/register", "Start building"], ["/login", "Sign in"], ["/pricing", "Pricing"]];
  return (
    <header className="relative z-30">
      <div className="mx-auto max-w-6xl px-5 sm:px-8 h-20 flex items-center justify-between">
        <Link to="/" aria-label="Kikoa home"><Logo size={34} /></Link>
        <button onClick={() => setOpen(true)} aria-label="Open menu" aria-expanded={open}
          className="size-12 grid place-items-center rounded-2xl border border-white/10 bg-navy-950/40 hover:bg-navy-950/70 backdrop-blur">
          <Menu className="size-6" />
        </button>
      </div>
      {open && (
        <div className="fixed inset-0 z-50 bg-navy-950/70 backdrop-blur-sm" onClick={() => setOpen(false)}>
          <nav aria-label="Main" onClick={(e) => e.stopPropagation()}
            className="fade-in absolute right-3 top-3 w-[min(320px,calc(100vw-24px))] rounded-3xl border border-line bg-navy-900 p-3 shadow-2xl">
            <div className="flex items-center justify-between px-3 h-12">
              <Logo size={24} />
              <button onClick={() => setOpen(false)} aria-label="Close menu" className="text-muted hover:text-white"><X className="size-5" /></button>
            </div>
            <ul className="mt-1">
              {links.map(([to, label], i) => (
                <li key={to}><Link to={to} onClick={() => setOpen(false)}
                  className={i === 0 ? "mt-1 mb-2 flex h-12 items-center justify-center rounded-2xl bg-blue font-medium hover:bg-blue-600" : "flex h-11 items-center rounded-xl px-3 text-white/90 hover:bg-navy-800"}>{label}</Link></li>
              ))}
            </ul>
            <div className="mt-2 flex gap-4 border-t border-line px-3 pt-3 pb-1 text-[13px] text-subtle">
              <Link to="/terms" onClick={() => setOpen(false)} className="hover:text-white">Terms</Link>
              <Link to="/privacy" onClick={() => setOpen(false)} className="hover:text-white">Privacy</Link>
            </div>
          </nav>
        </div>
      )}
    </header>
  );
}

export default function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-full flex flex-col hero-bg">
      <SiteHeader />
      <main className="flex-1">{children}</main>
    </div>
  );
}
