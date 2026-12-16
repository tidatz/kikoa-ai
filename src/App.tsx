import { lazy, Suspense, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";
import { useAuth, isAdmin } from "./lib/auth";
import { Spinner } from "./components/ui";
import Pricing from "./pages/Pricing";
import { Login, Register, ResetPassword, RecoveryGate } from "./pages/Auth";
import { Terms, Privacy } from "./pages/Legal";
import StudioShell from "./components/StudioShell";

const Landing = lazy(() => import("./pages/Landing"));
const BuildEntry = lazy(() => import("./pages/BuildEntry"));
const ZuriTrial = lazy(() => import("./pages/ZuriTrial"));
const Workspace = lazy(() => import("./pages/studio/Workspace"));
const Domains = lazy(() => import("./pages/studio/Domains"));
const Databases = lazy(() => import("./pages/studio/Databases"));
const Deployments = lazy(() => import("./pages/studio/Deployments"));
const Billing = lazy(() => import("./pages/studio/Billing"));
const Settings = lazy(() => import("./pages/studio/Settings"));
const Admin = lazy(() => import("./pages/admin/Admin"));

function Protected({ children, admin }: { children: ReactNode; admin?: boolean }) {
  const { ready, signedIn, me } = useAuth();
  const loc = useLocation();
  if (!ready) return <Spinner label="Loading KIKOA…" />;
  if (!signedIn) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  if (admin && !isAdmin(me)) return <Navigate to="/build" replace />;
  return <>{children}</>;
}

export default function App() {
  return (
    <RecoveryGate>
      <Suspense fallback={<Spinner />}>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/build" element={<BuildEntry />} />
          <Route path="/examples/zuri" element={<ZuriTrial />} />
          <Route path="/pricing" element={<Pricing />} />
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/terms" element={<Terms />} />
          <Route path="/privacy" element={<Privacy />} />
          <Route path="/app" element={<Navigate to="/build" replace />} />
          <Route path="/app/projects" element={<Navigate to="/build#recent" replace />} />
          <Route path="/app/projects/new" element={<Navigate to="/build" replace />} />
          <Route path="/app/templates" element={<Navigate to="/build#templates" replace />} />
          <Route path="/app/projects/:id" element={<Protected><Workspace /></Protected>} />
          <Route path="/app" element={<Protected><StudioShell /></Protected>}>
            <Route path="domains" element={<Domains />} />
            <Route path="databases" element={<Databases />} />
            <Route path="deployments" element={<Deployments />} />
            <Route path="billing" element={<Billing />} />
            <Route path="settings" element={<Settings />} />
            <Route path="admin" element={<Protected admin><Admin /></Protected>} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </RecoveryGate>
  );
}
