import { manualReviewFingerprint } from "./application-release.ts";
import { userSecret } from "./integrations.ts";
import { discoverResources, type ConnectorProvider, type Credential } from "./connector-client.ts";
import { notFound, unavailable } from "../http.ts";

export async function connectorCredential(userId: string, provider: ConnectorProvider): Promise<Credential> {
  const row = await userSecret(userId, provider);
  if (!row?.secret.token) throw unavailable(`Connect your ${provider} account in Settings → Integrations first.`);
  return { secret: { token: row.secret.token }, config: { teamId: row.config.teamId } };
}

export async function confirmProviderResource(credential: Credential, provider: ConnectorProvider, id: string) {
  const [target] = await discoverResources(provider, credential, id);
  if (!target) throw notFound("Provider resource");
  return target;
}

export function deploymentApprovalPayload(dep: { id: string; versionId: string | null; provider: string; providerSiteId?: string | null; logs?: unknown }) {
  const review = manualReviewFingerprint(dep.logs);
  return { deploymentId: dep.id, versionId: dep.versionId, provider: dep.provider,
    ...(dep.providerSiteId ? { targetId: dep.providerSiteId } : {}), ...(review ? { manualBackendReview: review } : {}) };
}
