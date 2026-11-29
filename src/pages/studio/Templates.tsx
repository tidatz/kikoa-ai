import { Link } from "react-router";
import { ArrowRight } from "lucide-react";
import { Card, SectionTitle } from "../../components/ui";
import { TEMPLATES } from "../../lib/templates";

export default function Templates() {
  return (
    <div className="fade-in">
      <SectionTitle title="Templates" desc="Pick a starting brief. It opens in the prompt box so you can adjust it before building." />
      <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">
        {TEMPLATES.map((t) => (
          <Link key={t.id} to={`/app?template=${t.id}`}>
            <Card className="p-5 h-full hover:border-blue/50 transition-colors">
              <h3 className="font-semibold">{t.name}</h3>
              <p className="text-sm text-muted mt-2 line-clamp-3">{t.idea}</p>
              <p className="text-[13px] text-cyan mt-4 inline-flex items-center gap-1">Use this <ArrowRight className="size-3.5" /></p>
            </Card>
          </Link>
        ))}
      </div>
    </div>
  );
}
