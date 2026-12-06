import { useRef } from "react";
import { Outlet, Link, useLocation, useNavigate } from "react-router";
import { ArrowUpRight, ChevronRight, Coins, CreditCard, Database, FolderKanban, Globe2, LogOut, Menu, Plug, Plus, Rocket, Settings, Shield, Tags, X, type LucideIcon } from "lucide-react";
import { Logo, Notice } from "./ui";
import { useAuth, isAdmin, type Me } from "../lib/auth";
import { COIN_TOP_UP_PATH } from "../lib/coin-top-up";
import "./studio.css";

type NavItem = { to: string; label: string; icon: LucideIcon };
const NAV: { label: string; items: NavItem[] }[] = [
  { label: "WORKSPACE", items: [
    { to: "/build#recent", label: "My projects", icon: FolderKanban },
  ] },
  { label: "INFRASTRUCTURE", items: [
    { to: "/app/domains", label: "Domains", icon: Globe2 },
    { to: "/app/databases", label: "Databases", icon: Database },
    { to: "/app/deployments", label: "Deployments", icon: Rocket },
    { to: "/app/settings?tab=integrations", label: "Connectors", icon: Plug },
  ] },
  { label: "ACCOUNT", items: [
    { to: "/pricing", label: "Pricing", icon: Tags },
    { to: COIN_TOP_UP_PATH, label: "Buy AI Coins", icon: Coins },
    { to: "/app/billing", label: "Billing & usage", icon: CreditCard },
    { to: "/app/settings", label: "Settings", icon: Settings },
  ] },
];
const adminRoute: NavItem = { to: "/app/admin", label: "Admin", icon: Shield };
const newRoute = "/build";

function Brand() {
  return <span className="studio-brand"><Logo size={29} /><small>STUDIO</small></span>;
}

export default function StudioShell() {
  const { me, logout, callbackMessage } = useAuth();
  const location = useLocation();
  const nav = useNavigate();
  const menuRef = useRef<HTMLDialogElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const params = new URLSearchParams(location.search);
  const connectors = params.get("tab") === "integrations";
  const topUp = params.get("coins") === "1";
  const close = () => menuRef.current?.close();
  const signOut = async () => { close(); await logout(); nav("/"); };

  function active(to: string) {
    if (to === COIN_TOP_UP_PATH) return location.pathname === "/app/billing" && topUp;
    if (to === "/app/billing") return location.pathname === to && !topUp;
    if (to === "/app/settings?tab=integrations") return location.pathname === "/app/settings" && connectors;
    if (to === "/app/settings") return location.pathname === to && !connectors;
    return location.pathname === to;
  }

  function navigation() {
    return (
      <nav className="studio-nav-groups" aria-label="Studio navigation">
        {NAV.map((group) => (
          <section key={group.label}>
            <p>{group.label}</p>
            {[...group.items, ...(group.label === "ACCOUNT" && isAdmin(me) ? [adminRoute] : [])].map((i) => (
              <Link key={i.to} to={i.to} aria-current={active(i.to) ? "page" : undefined} onClick={close} className="studio-nav-item">
                <i.icon size={17} aria-hidden="true" /><span>{i.label}</span>{active(i.to) && <ChevronRight size={14} aria-hidden="true" />}
              </Link>
            ))}
          </section>
        ))}
      </nav>
    );
  }

  return (
    <div className="studio-shell">
      <aside className="studio-sidebar">
        <Link to="/build" className="studio-sidebar-brand" aria-label="KIKOA Studio home"><Brand /></Link>
        <Link to={newRoute} aria-current={active(newRoute) ? "page" : undefined} className="studio-primary studio-primary-link studio-new"><Plus size={18} aria-hidden="true" /> New project</Link>
        <div className="studio-nav-scroll scroll-thin">{navigation()}</div>
        <Account me={me} onLogout={signOut} />
      </aside>

      <header className="studio-mobile-head">
        <Link to="/build" aria-label="KIKOA Studio home"><Brand /></Link>
        <div>
          {me && <Link to="/app/billing" className="studio-mobile-coins" aria-label={`${me.balance} AI Coins, view billing`}><Coins size={15} aria-hidden="true" />{me.balance}</Link>}
          <button type="button" ref={menuButton} className="studio-menu-toggle" aria-label="Open Studio menu" aria-haspopup="dialog" onClick={() => menuRef.current?.showModal()}><Menu size={21} aria-hidden="true" /></button>
        </div>
      </header>

      <dialog ref={menuRef} className="studio-menu-dialog" aria-label="Studio menu" onClose={() => menuButton.current?.focus()} onClick={(e) => { if (e.target === menuRef.current) close(); }}>
        <div className="studio-drawer">
          <div className="studio-drawer-head"><Link to="/build" onClick={close}><Brand /></Link><button className="studio-menu-toggle" type="button" onClick={close} aria-label="Close Studio menu"><X size={21} aria-hidden="true" /></button></div>
          <Link to={newRoute} aria-current={active(newRoute) ? "page" : undefined} onClick={close} className="studio-primary studio-primary-link studio-new"><Plus size={18} aria-hidden="true" /> New project</Link>
          <div className="studio-nav-scroll scroll-thin">{navigation()}</div>
          <Account me={me} onLogout={signOut} onNavigate={close} />
        </div>
      </dialog>

      <main className="studio-main">
        {callbackMessage && <div className="mb-4"><Notice tone="ok">{callbackMessage}</Notice></div>}
        <Outlet />
      </main>
    </div>
  );
}

function Account({ me, onLogout, onNavigate }: { me: Me | null; onLogout: () => void; onNavigate?: () => void }) {
  if (!me) return null;
  const display = me.user.name?.trim() || me.user.email;
  const first = display.slice(0, 1).toUpperCase();
  return (
    <div className="studio-account">
      <Link to="/app/billing" className="studio-account-coins" onClick={onNavigate}>
        <span className="studio-coin-icon"><Coins size={17} aria-hidden="true" /></span>
        <span><strong>{me.balance.toLocaleString()} AI Coins</strong><small>{me.plan?.name ?? "Your"} package</small></span>
        <ArrowUpRight size={15} aria-hidden="true" />
      </Link>
      <div className="studio-account-user">
        <span className="studio-avatar" aria-hidden="true">{first}</span>
        <span><strong title={display}>{display}</strong><small>{me.user.role.replaceAll("_", " ")}</small></span>
        <button type="button" onClick={onLogout} className="studio-menu-toggle" aria-label="Sign out" title="Sign out"><LogOut size={17} aria-hidden="true" /></button>
      </div>
    </div>
  );
}
