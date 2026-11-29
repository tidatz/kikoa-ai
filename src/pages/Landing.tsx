import { useState } from "react";
import { useNavigate } from "react-router";
import PublicLayout from "../components/PublicLayout";
import PromptBox, { pendingPrompt, type Ref } from "../components/PromptBox";
import Mascot from "../components/Mascot";
import { Notice } from "../components/ui";
import { useAuth } from "../lib/auth";
import { startProject } from "../lib/start";

export default function Landing() {
  const { signedIn, refresh } = useAuth();
  const nav = useNavigate();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const go = async (text: string, refs: Ref[]) => {
    if (!signedIn) { pendingPrompt.save(text); nav("/register"); return; }
    setBusy(true); setErr(null);
    try { const id = await startProject(text, refs); await refresh(); nav(`/app/projects/${id}`); }
    catch (e) { setErr((e as Error).message); setBusy(false); }
  };

  return (
    <PublicLayout>
      <section className="relative overflow-hidden min-h-[calc(100vh-5rem)] flex flex-col">
        {/* atmosphere */}
        <div aria-hidden className="globe absolute -left-40 top-10 size-[520px] rounded-full opacity-80" />
        <div aria-hidden className="absolute right-[-20%] -top-40 size-[900px] rounded-full border border-blue/20" />
        <div aria-hidden className="dots absolute left-8 bottom-28 h-16 w-28 opacity-70" />
        <Mascot className="sm:hidden float absolute -right-14 top-20 w-[58%] opacity-95 pointer-events-none" />

        <div className="relative flex-1 mx-auto w-full max-w-6xl px-5 sm:px-8 grid lg:grid-cols-[1.1fr_0.9fr] items-center gap-6 pb-28 pt-4">
          <div className="relative z-10">
            <h1 className="rise font-display font-extrabold leading-[0.98] tracking-[-0.03em] text-[clamp(3.2rem,9vw,6.4rem)]">
              Build<br />
              <span className="text-transparent bg-clip-text bg-gradient-to-r from-[#2F86FF] to-[#4FB4FF]">Website</span><br />
              With <span className="text-transparent bg-clip-text bg-gradient-to-b from-[#FFD54A] to-[#FFAE00]">AI</span>
            </h1>
            <p className="rise mt-6 border-l-[3px] border-gold pl-4 text-[clamp(1.05rem,2.2vw,1.35rem)] leading-snug text-white/85" style={{ animationDelay: ".08s" }}>
              Your Ideas. Our AI.<br />Stunning Websites.
            </p>
            <div className="rise mt-9 max-w-xl" style={{ animationDelay: ".16s" }}>
              <PromptBox busy={busy} onSubmit={go} canAttach={signedIn} autoFocus
                placeholder="e.g. A website for my restaurant in Arusha with a menu and a booking form"
                footer={signedIn ? "Press Enter to start" : "Free account · 10 AI Coins to start"} />
              {err && <div className="mt-3"><Notice tone="bad">{err}</Notice></div>}
            </div>
          </div>

          <div className="relative hidden sm:block -mt-10 lg:mt-0 pointer-events-none">
            <Mascot className="float mx-auto w-[min(440px,80%)] drop-shadow-[0_0_60px_#1F6BFF66]" />
          </div>
        </div>

        {/* bottom wave */}
        <svg aria-hidden viewBox="0 0 1440 160" preserveAspectRatio="none" className="absolute bottom-0 left-0 w-full h-24 sm:h-32">
          <defs>
            <linearGradient id="wave-a" x1="0" x2="1"><stop offset="0" stopColor="#1F6BFF" stopOpacity="0.2" /><stop offset="1" stopColor="#2F86FF" /></linearGradient>
          </defs>
          <path d="M0 120 C360 40 720 160 1080 80 C1260 40 1380 50 1440 60 L1440 160 L0 160 Z" fill="url(#wave-a)" />
          <path d="M0 150 C380 90 760 170 1100 110 C1280 80 1400 95 1440 100 L1440 160 L0 160 Z" fill="#EEF3FF" />
        </svg>
      </section>
    </PublicLayout>
  );
}
