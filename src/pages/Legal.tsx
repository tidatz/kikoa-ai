import type { ReactNode } from "react";
import PublicLayout from "../components/PublicLayout";

function Doc({ title, children }: { title: string; children: ReactNode }) {
  return (
    <PublicLayout>
      <article className="mx-auto max-w-3xl px-4 sm:px-6 py-14 text-[15px] leading-relaxed text-white/85 [&_h2]:text-white [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:mt-8 [&_h2]:mb-2 [&_p]:mb-3 [&_ul]:list-disc [&_ul]:pl-5 [&_li]:mb-1">
        <h1 className="text-3xl font-semibold text-white mb-2">{title}</h1>
        <p className="text-subtle text-sm mb-8">Effective 29 November 2026</p>
        {children}
      </article>
    </PublicLayout>
  );
}

export function Terms() {
  return (
    <Doc title="Terms of Service">
      <p>These terms govern your use of KIKOA AI ("KIKOA"), an AI-powered platform for planning, generating, testing and publishing software projects.</p>
      <h2>Your account</h2>
      <p>You must provide accurate registration details and keep your password secure. You are responsible for activity on your account. We may suspend accounts that abuse the service, attempt to bypass account or feature restrictions, or use KIKOA for unlawful purposes.</p>
      <h2>Your projects and content</h2>
      <p>You own the ideas you submit and the code KIKOA generates for your projects, subject to the licences of any third-party libraries included. You are responsible for reviewing generated software before publishing it, and for the content you publish, including business details, prices and legal notices.</p>
      <h2>AI Coins and packages</h2>
      <ul>
        <li>Packages are billed monthly in Tanzanian Shillings (TZS) through our payment provider, Snippe.</li>
        <li>A subscription is activated only after the payment is confirmed by the provider.</li>
        <li>The cost in AI Coins is shown before each chargeable AI task. Tasks that fail without producing a usable result are refunded.</li>
        <li>The Free package's 10 AI Coins are a one-time grant. Monthly Coin grants for paid packages are shown on the Pricing page. AI use draws from your available Coin balance, without a daily or monthly Coin spending cap. Unused Coins carry forward between billing periods.</li>
        <li>Additional Coins can be purchased separately. Coins add to your balance after Snippe confirms payment and do not change your package or which features it includes.</li>
        <li>If a subscription expires, your projects are kept and Free package features and project limits apply until you renew.</li>
      </ul>
      <h2>Third-party services</h2>
      <p>Databases, deployments, DNS and repositories you connect (for example Supabase, Netlify, Vercel, Cloudflare or GitHub) are provided by those companies under their own terms and may bill you directly. KIKOA asks for your approval before creating paid resources, publishing to production or changing DNS.</p>
      <h2>Availability and liability</h2>
      <p>KIKOA is provided on an "as is" basis. AI output can contain mistakes; automated checks reduce but do not eliminate them. To the extent permitted by law, KIKOA is not liable for indirect or consequential losses arising from use of generated software.</p>
      <h2>Changes</h2>
      <p>We may update these terms. Material changes will be announced in the Studio before they take effect.</p>
    </Doc>
  );
}

export function Privacy() {
  return (
    <Doc title="Privacy Policy">
      <p>This policy explains what KIKOA AI collects and how it is used.</p>
      <h2>What we collect</h2>
      <ul>
        <li>Account details: name, email address and authentication records.</li>
        <li>Project data: your descriptions, uploaded references, generated files, checkpoints, conversations and build, test and deployment logs.</li>
        <li>Billing records: package or Coin purchase, payment status, amount, a masked phone number and the provider's payment reference. We never receive or store your mobile money PIN.</li>
        <li>Usage records: AI tasks run, tokens used and AI Coin transactions.</li>
        <li>Credentials you connect for third-party services, stored encrypted and used only to perform actions you request.</li>
      </ul>
      <h2>How we use it</h2>
      <p>To operate the platform, run the AI tasks you request, enforce package limits, process payments, keep the service secure and provide support. Your project content is sent to AI model providers only to perform tasks you start.</p>
      <h2>Isolation and security</h2>
      <p>Project data is isolated per account with database row-level security. Generated code runs only in isolated sandboxes or your browser's sandboxed preview. Secrets are encrypted at rest and never sent to the browser.</p>
      <h2>Retention and deletion</h2>
      <p>Projects are retained while your account exists, including after a subscription lapses. You can delete a project at any time; financial records are retained as required by law.</p>
      <h2>Contact</h2>
      <p>For privacy requests, contact KIKOA support from the email address registered on your account.</p>
    </Doc>
  );
}
