import { type ReactNode } from "react";
import { Link, NavLink } from "react-router";
import { Logo, cx } from "./ui";
import { useAuth } from "../lib/auth";

export default function PublicLayout({ children }: { children: ReactNode }) {
  const { signedIn } = useAuth();
  return (
    <div className="min-h-full flex flex-col">
      <header className="sticky top-0 z-30 border-b border-line/70 bg-navy-900/85 backdrop-blur">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 h-16 flex items-center justify-between">
          <Link to="/" aria-label="KIKOA AI home"><Logo /></Link>
          <nav className="flex items-center gap-1 sm:gap-2 text-sm">
            <NavLink to="/pricing" className={({ isActive }) => cx("px-2 sm:px-3 py-2 rounded-lg", isActive ? "text-white" : "text-muted hover:text-white")}>Pricing</NavLink>
            {signedIn ? (
              <Link to="/build" className="h-9 px-2.5 sm:px-4 inline-flex items-center rounded-lg bg-blue hover:bg-blue-600 font-medium whitespace-nowrap">Open Studio</Link>
            ) : (
              <>
                <Link to="/login" className="px-2 sm:px-3 py-2 whitespace-nowrap text-muted hover:text-white">Sign in</Link>
                <Link to="/register" className="h-9 px-2.5 sm:px-4 inline-flex items-center rounded-lg bg-blue hover:bg-blue-600 font-medium whitespace-nowrap">Start free</Link>
              </>
            )}
          </nav>
        </div>
      </header>
      <main className="flex-1">{children}</main>
      <footer className="border-t border-line">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 py-8 flex flex-col sm:flex-row gap-4 justify-between text-sm text-muted">
          <div className="flex items-center gap-3"><Logo size={22} /><span className="text-subtle">Your Idea. Our AI. Complete Software.</span></div>
          <div className="flex gap-5">
            <Link to="/pricing" className="hover:text-white">Pricing</Link>
            <Link to="/terms" className="hover:text-white">Terms</Link>
            <Link to="/privacy" className="hover:text-white">Privacy</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
