import { and, eq } from "drizzle-orm";
import { databases } from "../../db/schema.ts";
import { asSystem } from "../db.ts";
import { browserDbModule, selectBrowserDbConfig, type DbEnvironment } from "./browser-db-config.ts";

export async function readBrowserDatabase(projectId: string, environment: DbEnvironment) {
  const rows = await asSystem(tx => tx.select({
    environment: databases.environment, status: databases.status, apiUrl: databases.apiUrl, anonKey: databases.anonKey,
  }).from(databases).where(and(eq(databases.projectId, projectId), eq(databases.environment, environment), eq(databases.status, "active"))));
  return selectBrowserDbConfig(rows, environment);
}
export async function projectDbModule(projectId: string, environment: DbEnvironment) {
  return browserDbModule(await readBrowserDatabase(projectId, environment));
}
