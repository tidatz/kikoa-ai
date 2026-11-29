import { api } from "./api";
import type { Ref } from "../components/PromptBox";

/** Creates a project from one prompt. The server plans it and starts the build automatically. */
export async function startProject(idea: string, refs: Ref[] = []): Promise<string> {
  const r = await api.post("/projects", { idea, autoBuild: true, references: refs.map(({ key, url }) => ({ key, url })) }, { idempotent: true });
  return r.project.id;
}
