import { createResource } from './useResource.js';
import { prescriptionsApi } from './resources.js';

// RULES.md #6 — the drug catalog feeding the prescription form's live name
// suggestions is shared by every prescriber. One shared resource with a long
// ttl: the catalog turns over with engine releases, not minute to minute, so
// 5 minutes of cache is plenty and a failed read simply leaves the form as
// plain free-text entry (errors are not cached; the next mount retries).
export const drugResource = createResource(() => prescriptionsApi.drugs(), { ttlMs: 300000 });
