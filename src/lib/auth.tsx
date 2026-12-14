import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { getUser, handleAuthCallback, onAuthChange, logout as idLogout } from "@netlify/identity";
import { api } from "./api";

export interface Me {
  user: { id: string; email: string; name: string | null; role: "super_admin" | "admin" | "user"; emailVerified: boolean };
  plan: any; planState: string; subscription: any;
  features: string[]; balance: number; usedToday: number; usedThisPeriod: number;
}

interface AuthState {
  ready: boolean; signedIn: boolean; me: Me | null; refresh: () => Promise<void>; logout: () => Promise<void>;
  recovery: boolean; clearRecovery: () => void; callbackMessage: string | null; callbackType: string | null;
}

const Ctx = createContext<AuthState>(null as any);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [me, setMe] = useState<Me | null>(null);
  const [recovery, setRecovery] = useState(false);
  const [callbackMessage, setCallbackMessage] = useState<string | null>(null);
  const [callbackType, setCallbackType] = useState<string | null>(null);
  const callback = useRef<ReturnType<typeof handleAuthCallback> | null>(null);

  const refresh = useCallback(async () => {
    const u = await getUser().catch(() => null);
    setSignedIn(!!u);
    if (u) {
      try { setMe(await api.get<Me>("/me")); } catch { setMe(null); }
    } else { setMe(null); setRecovery(false); }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const r = await (callback.current ??= handleAuthCallback());
        if (r) setCallbackType(r.type);
        if (r?.type === "recovery") setRecovery(true);
        if (r?.type === "confirmation") setCallbackMessage("Email confirmed. Welcome to KIKOA AI.");
        if (r?.type === "email_change") setCallbackMessage("Email address updated.");
      } catch (e) { setCallbackMessage((e as Error).message); }
      await refresh();
      setReady(true);
    })();
    return onAuthChange((ev) => { if (ev === "recovery") setRecovery(true); refresh(); });
  }, [refresh]);

  const logout = useCallback(async () => { await idLogout().catch(() => {}); setMe(null); setSignedIn(false); setRecovery(false); }, []);

  return <Ctx.Provider value={{ ready, signedIn, me, refresh, logout, recovery, clearRecovery: () => setRecovery(false), callbackMessage, callbackType }}>{children}</Ctx.Provider>;
}

export const useAuth = () => useContext(Ctx);
export const isAdmin = (me: Me | null) => me?.user.role === "admin" || me?.user.role === "super_admin";
