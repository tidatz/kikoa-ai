import { Link } from "react-router";
import { useAuth } from "../lib/auth";
import "./Entry.css";

export default function Landing() {
  const { signedIn } = useAuth();
  return <main className="k-home"><div className="k-home-art">
    <h1 className="sr-only">Build Website With AI</h1>
    <p className="sr-only">Your Ideas. Our AI. Stunning Websites.</p>
    <img src="/kikoa/home.webp" width="941" height="1672" alt="" fetchPriority="high" />
    <Link className="k-home-start" to="/build" aria-label="Start Building"><span className="sr-only">Start Building</span></Link>
    <details className="k-home-menu"><summary aria-label="Open menu"></summary>
      <nav aria-label="Main navigation"><Link to="/build">Start Building</Link><Link to="/pricing">Pricing</Link><Link to={signedIn ? "/build" : "/login"}>{signedIn ? "Studio" : "Sign in"}</Link></nav>
    </details>
  </div></main>;
}
