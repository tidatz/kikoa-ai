import { Link } from "react-router";
import { ArrowRight, MessageSquareText, ListChecks, Code2, FlaskConical, Eye, Rocket, Database, Globe, ShieldCheck, Coins, GitBranch, Smartphone } from "lucide-react";
import PublicLayout from "../components/PublicLayout";

const STEPS = [
  { icon: MessageSquareText, title: "Describe", text: "Explain the business, website or system in your own words. Attach references if you have them." },
  { icon: ListChecks, title: "Plan", text: "A Product Analyst and Solution Architect turn it into requirements, pages, data model and tasks for your approval." },
  { icon: Code2, title: "Build", text: "Specialist engineers implement each task with targeted file edits — never regenerating what already works." },
  { icon: FlaskConical, title: "Test", text: "Automated checks run on every build. Failures go to a Debugging Engineer before anything is called ready." },
  { icon: Eye, title: "Preview", text: "See the live result in an isolated preview, switch device sizes and ask for changes in plain language." },
  { icon: Rocket, title: "Publish", text: "Approve production, publish to KIKOA Hosting, Netlify or Vercel, and connect your own domain." },
];

const BUILDS = ["Business & corporate websites", "Landing pages", "Restaurants & hotels", "Schools & churches", "Real estate listings", "Portfolios & agencies", "Booking & appointments", "Customer portals", "Inventory & CRM tools", "Membership sites", "Documentation", "Internal dashboards"];

export default function Landing() {
  return (
    <PublicLayout>
      <section className="relative overflow-hidden">
        <div className="absolute inset-0 grid-bg pointer-events-none" aria-hidden />
        <div className="absolute -top-40 left-1/2 -translate-x-1/2 w-[900px] h-[500px] rounded-full bg-blue/20 blur-[120px] pointer-events-none" aria-hidden />
        <div className="relative mx-auto max-w-6xl px-4 sm:px-6 pt-16 sm:pt-24 pb-16">
          <p className="inline-flex items-center gap-2 rounded-full border border-line bg-navy-850/80 px-3 py-1 text-[12px] text-muted">
            <span className="size-1.5 rounded-full bg-cyan" /> AI Website & Software Builder
          </p>
          <h1 className="mt-6 text-4xl sm:text-6xl font-semibold leading-[1.05] max-w-4xl">
            Your Idea. Our AI.<br /><span className="text-transparent bg-clip-text bg-gradient-to-r from-blue to-cyan">Complete Software.</span>
          </h1>
          <p className="mt-6 text-lg text-muted max-w-2xl leading-relaxed">
            KIKOA AI is a software studio run by AI engineers. Describe what you need; get a planned, built, tested and published website or web application — with its database, domain and deployments managed in one place.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link to="/register" className="h-12 px-6 inline-flex items-center gap-2 rounded-lg bg-blue hover:bg-blue-600 font-medium">Start building free <ArrowRight className="size-4" /></Link>
            <Link to="/pricing" className="h-12 px-6 inline-flex items-center rounded-lg border border-line hover:border-blue/60 bg-navy-850">See packages</Link>
          </div>
          <p className="mt-4 text-[13px] text-subtle">Free package includes 10 AI Coins. No card or mobile money needed to start.</p>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 sm:px-6 py-16">
        <h2 className="text-2xl sm:text-3xl font-semibold">From a sentence to a published product</h2>
        <p className="text-muted mt-2 max-w-2xl">One continuous workflow. Every step is saved, so a refresh or a new session never loses your project's history.</p>
        <ol className="mt-10 grid sm:grid-cols-2 lg:grid-cols-3 gap-px bg-line rounded-2xl overflow-hidden border border-line">
          {STEPS.map((s, i) => (
            <li key={s.title} className="bg-navy-900 p-6">
              <div className="flex items-center gap-3">
                <span className="font-mono text-[12px] text-subtle">0{i + 1}</span>
                <s.icon className="size-5 text-cyan" />
                <h3 className="font-semibold">{s.title}</h3>
              </div>
              <p className="text-muted text-sm mt-3 leading-relaxed">{s.text}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="border-y border-line bg-navy-950/40">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 py-16 grid lg:grid-cols-2 gap-12">
          <div>
            <h2 className="text-2xl sm:text-3xl font-semibold">A studio, not a chatbot</h2>
            <p className="text-muted mt-3 leading-relaxed">The AI Builder workspace puts your project files, the AI conversation, build progress and a live preview side by side — with terminal output, test results, checkpoints and deployment history one tap away.</p>
            <ul className="mt-8 space-y-4 text-sm">
              {[
                [Database, "Managed PostgreSQL", "Connect Supabase and KIKOA provisions the database, applies migrations with Row Level Security and shows tables, relationships and indexes."],
                [Globe, "Custom domains & DNS", "Verify ownership, review proposed DNS changes, apply them through Cloudflare or follow manual steps, then confirm HTTPS."],
                [GitBranch, "Your code is yours", "Every build is a restorable checkpoint. Sync to your GitHub repository whenever you want."],
                [ShieldCheck, "Safe by design", "Generated code runs only in isolated sandboxes. Secrets stay on the server. Production changes always need your approval."],
              ].map(([Icon, t, d]: any) => (
                <li key={t} className="flex gap-3"><Icon className="size-5 text-blue shrink-0 mt-0.5" /><div><p className="font-medium">{t}</p><p className="text-muted mt-0.5 leading-relaxed">{d}</p></div></li>
              ))}
            </ul>
          </div>
          <div>
            <h3 className="font-semibold">What people build with KIKOA</h3>
            <div className="mt-4 flex flex-wrap gap-2">
              {BUILDS.map((b) => <span key={b} className="rounded-lg border border-line bg-navy-850 px-3 py-1.5 text-sm text-white/85">{b}</span>)}
            </div>
            <div className="mt-8 rounded-xl border border-line bg-navy-850 p-5 text-sm">
              <p className="flex items-center gap-2 font-medium"><Smartphone className="size-4 text-cyan" /> Mobile apps</p>
              <p className="text-muted mt-2 leading-relaxed">KIKOA builds responsive web apps and installable PWAs today. Native Android and iOS builds (Expo) are on the roadmap — we will not label a website as a native app.</p>
            </div>
            <div className="mt-4 rounded-xl border border-line bg-navy-850 p-5 text-sm">
              <p className="flex items-center gap-2 font-medium"><Coins className="size-4 text-cyan" /> Honest AI usage</p>
              <p className="text-muted mt-2 leading-relaxed">You see the coin cost before every AI task. Failed tasks that produce nothing usable are refunded automatically, and checks, previews and navigation are always free.</p>
            </div>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 sm:px-6 py-20 text-center">
        <h2 className="text-3xl font-semibold">Describe it. We'll build it.</h2>
        <p className="text-muted mt-3">Pay in TZS with M-Pesa, Airtel Money, Mixx by Yas or Halotel when you're ready to grow.</p>
        <Link to="/register" className="mt-8 h-12 px-6 inline-flex items-center gap-2 rounded-lg bg-blue hover:bg-blue-600 font-medium">Create your first project <ArrowRight className="size-4" /></Link>
      </section>
    </PublicLayout>
  );
}
