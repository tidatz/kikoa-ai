import { Link } from "react-router";
import { Card, SectionTitle, Notice } from "../../components/ui";
import { TEMPLATES } from "../../lib/templates";

export default function Templates() {
  return (
    <div className="fade-in">
      <SectionTitle title="Templates" desc="Starting briefs for common projects. Pick one, adjust the description to your business, and KIKOA plans and builds it for you." />
      <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">
        {TEMPLATES.map((t) => (
          <Link key={t.id} to={`/app/projects/new?template=${t.id}`}>
            <Card className="p-5 h-full hover:border-blue/50 transition-colors">
              <h3 className="font-semibold">{t.name}</h3>
              <p className="text-sm text-muted mt-2 line-clamp-4">{t.idea}</p>
              <p className="text-[13px] text-cyan mt-4">Use this brief →</p>
            </Card>
          </Link>
        ))}
      </div>
      <div className="mt-5 max-w-2xl"><Notice>Templates contain no fake business content. Replace placeholders such as your phone number, address and prices after the build, or include them in the description.</Notice></div>
    </div>
  );
}
