// Compatibility names for the reviewed Zuri patch; all business templates now share the same publishing policy.
import { projectTemplateContracts, type TemplateProject, type TemplateSpec } from "../engine/template-contracts.ts";
export {
  assessTemplatePublishing as assessZuriPublishing,
  templateMigrationManifest as zuriMigrationManifest,
  templateBindingLog as zuriBindingLog,
  readTemplateBinding as readZuriBinding,
  productionApprovalMatches,
  type MigrationRecord,
  type TemplateDatabaseBinding as ZuriDatabaseBinding,
} from "./template-publishing.ts";

export function isZuriBookingProject(project: TemplateProject, files: Record<string, string>, specs: readonly TemplateSpec[] = []) {
  return projectTemplateContracts(project, files, specs).some(contract => contract.id === "zuri");
}
