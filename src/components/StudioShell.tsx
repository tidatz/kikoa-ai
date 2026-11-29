import { useState } from "react";
import { NavLink, Outlet, Link, useNavigate } from "react-router";
import { Plus, FolderKanban, LayoutTemplate, Globe, Database, Rocket, CreditCard, Settings, Shield, LogOut, Menu, X, Coins } from "lucide-react";
import { Logo, cx, Notice } from "./ui";
import { useAuth, isAdmin } from "../lib/auth";

type Item = { to: string; label: string; icon: any; end?: boolean };
const BUILD: Item[] = [
  { to: "/app", label: "New build", icon: Plus, end: true },
  { to: "/app/projects", label: "Projects", icon: FolderKanban },
  { to: "/app/templates", label: "Templates", icon: LayoutTemplate },
];
const CONNECT: Item[] = [
  { to: "/app/databases", label: "Databases", icon: Database },
  { to: "/app/domains", label: "Domains", icon: Globe },
  { to: "/app/deployments", label: "Deployments", icon: Rocket },
];
const ACCOUNT: Item[] = [
  { to: "/app/billing", label: "Billing", icon: CreditCard },
  { to: "/app/settings", label: "Settings", icon: Settings },
];

export default function StudioShell() {
  const { me, logout, callbackMessage } = useAuth();
  const [open, setOpen] = useState(false);
  const nav = useNavigate();
  const account = isAdmin(me) ? [...ACCOUNT, { to: "/app/admin", label: "Admin", icon: Shield }] : ACCOUNT;
  const group = (title: string | null, items: Item[]) => (
    <div className="mb-4">
      {title && <p className="px-3 mb-1 text-[11px] uppercase tracking-wider text-subtle">{title}</p>}
      {items.map((i) => (
        <NavLink key={i.to} to={i.to} end={i.end} onClick={() => setOpen(false)}
          className={({ isActive }) => cx("flex items-center gap-3 rounded-xl px-3 py-2 text-[14px] transition-colors", isActive ? "bg-blue/20 text-white" : "text-muted hover:text-white hover:bg-navy-800")}>
          <i.icon className="size-[18px]" />{i.label}
        </NavLink>
      ))}
    </div>
  );
  const sidebar = (
    <nav className="flex flex-col p-3" aria-label="Studio">
      {group(null, BUILD)}
      {group("Connect", CONNECT)}
      {group("Account", account)}
    </nav>
  );

  return (
    <div className="min-h-full lg:grid lg:grid-cols-[240px_1fr]">
      <aside className="hidden lg:flex flex-col border-r border-line bg-navy-950/50 sticky top-0 h-screen">
        <Link to="/app" className="px-5 h-16 flex items-center border-b border-line"><Logo /></Link>
        <div className="flex-1 overflow-y-auto scroll-thin">{sidebar}</div>
        <Account me={me} onLogout={async () => { await logout(); nav("/"); }} />
      </aside>

      <header className="lg:hidden sticky top-0 z-30 flex items-center justify-between h-14 px-4 border-b border-line bg-navy-900/95 backdrop-blur">
        <Link to="/app"><Logo size={24} /></Link>
        <div className="flex items-center gap-3">
          {me && <Link to="/app/billing" className="flex items-center gap-1 text-sm text-cyan"><Coins className="size-4" />{me.balance}</Link>}
          <button onClick={() => setOpen(true)} aria-label="Open menu"><Menu className="size-6" /></button>
        </div>
      </header>
      {open && (
        <div className="lg:hidden fixed inset-0 z-40 bg-navy-950/80" onClick={() => setOpen(false)}>
          <div className="absolute right-0 top-0 h-full w-72 bg-navy-900 border-l border-line flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-end p-3"><button onClick={() => setOpen(false)} aria-label="Close menu"><X className="size-6" /></button></div>
            <div className="flex-1 overflow-y-auto">{sidebar}</div>
            <Account me={me} onLogout={async () => { await logout(); nav("/"); }} />
          </div>
        </div>
      )}

      <main className="min-w-0 px-4 sm:px-6 lg:px-10 py-6 lg:py-8 max-w-[1400px]">
        {callbackMessage && <div className="mb-4"><Notice tone="ok">{callbackMessage}</Notice></div>}
        <Outlet />
      </main>
    </div>
  );
}

function Account({ me, onLogout }: { me: any; onLogout: () => void }) {
  if (!me) return null;
  return (
    <div className="border-t border-line p-4">
      <Link to="/app/billing" className="flex items-center justify-between rounded-lg bg-navy-800/70 px-3 py-2 mb-3 hover:bg-navy-800">
        <span className="text-[12px] text-muted">{me.plan?.name} package</span>
        <span className="flex items-center gap-1 text-sm font-medium text-cyan"><Coins className="size-4" />{me.balance}</span>
      </Link>
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm truncate">{me.user.name ?? me.user.email}</p>
          <p className="text-[12px] text-subtle truncate">{me.user.role.replace("_", " ")}</p>
        </div>
        <button onClick={onLogout} className="text-muted hover:text-white" aria-label="Sign out" title="Sign out"><LogOut className="size-4" /></button>
      </div>
    </div>
  );
}
