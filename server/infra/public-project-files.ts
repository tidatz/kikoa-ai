/** Only browser assets belong in a published static artifact. SQL and server files stay private. */
export function isPublicProjectFile(path: string) {
  if (!path || path.includes("\\") || path.startsWith("/") || path.split("/").some(part => !part || part.startsWith("."))) return false;
  if (/^(?:supabase|server|db|tests?|scripts|node_modules|netlify|docs)(?:\/|$)/i.test(path)) return false;
  if (/^(?:package(?:-lock)?\.json|tsconfig[^/]*\.json|[^/]*\.config\.(?:ts|json)|README(?:\.[^/]*)?)$/i.test(path)) return false;
  return /\.(?:html?|css|[cm]?js|json|svg|txt|xml|webmanifest|ico|png|jpe?g|webp|avif|gif|woff2?|ttf|otf|wasm|mp3|mp4|webm|pdf)$/i.test(path);
}

export function publicProjectFiles<T>(files: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(files).filter(([path]) => isPublicProjectFile(path)));
}
