/** Measurement-only candidate. The production build never imports this module.
 * A Vite experiment transform redirects ONLY Home's loader here. It does not
 * implement a deployed callable, service query or backend authorization.
 */
import type { QueryClient } from "@tanstack/react-query";
import { functions } from "../../../src/config/firebase";
import { httpsCallable } from "../../../src/shared/utils/sessionCallable";
import { runSessionRead, SessionChangedError } from "../../../src/shared/appShell/sessionLifecycle";
import {
  captureSectionEventSummaryRead, removeSectionEventSummaries,
  SECTION_EVENT_SUMMARIES_STALE_MS,
  type SectionEventSummaryRead,
} from "../../../src/shared/query/sectionEventSummaryCache";
import { toCanonicalUuid } from "../../../src/shared/utils/uuid";

export const HOME_CARD_PROTOTYPE_KEY = ["homeEventCardsPrototype"] as const;
export interface HomeCard {
  id: string;
  title: string;
  location?: string | null;
  guestOfHonour?: string | null;
  startDateTime: string;
  endDateTime: string;
}
interface Response { events: HomeCard[] }
interface OwnedResponse { result: Response; owner: SectionEventSummaryRead }
const pendingOwners = new WeakMap<QueryClient, Map<string, SectionEventSummaryRead>>();

/** The distinct key can never seed the complete section-list cache. Reusing its
 * revision fence lets existing invalidation reject an old prototype owner. This
 * is an experiment adapter, not a proposed production invalidation mechanism.
 */
export function loadSectionEventSummaries(client: QueryClient, sectionId: string, options: { force?: boolean } = {}) {
  return runSessionRead(async () => {
    if (options.force) {
      removeSectionEventSummaries(client);
      client.removeQueries({ queryKey: HOME_CARD_PROTOTYPE_KEY });
    }
    const scope = captureSectionEventSummaryRead(client, sectionId);
    const queryKey = [...HOME_CARD_PROTOTYPE_KEY, ...scope.queryKey.slice(1)];
    const key = JSON.stringify(queryKey);
    let owners = pendingOwners.get(client);
    if (!owners) { owners = new Map(); pendingOwners.set(client, owners); }
    const prior = client.getQueryData<OwnedResponse>(queryKey);
    const pendingOwner = owners.get(key);
    if (prior && !prior.owner.isCurrent() || pendingOwner && !pendingOwner.isCurrent()) client.removeQueries({ queryKey, exact: true });
    if (client.getQueryState(queryKey)?.fetchStatus !== "fetching") owners.set(key, scope);
    try {
      const owned = await client.fetchQuery({
        queryKey,
        queryFn: async () => {
          const call = httpsCallable<{ sectionId: string }, Response>(functions, "getHomeEventCardsForUser");
          const response = await call({ sectionId: toCanonicalUuid(sectionId) });
          if (!scope.isCurrent()) throw new SessionChangedError();
          return { result: response.data, owner: scope };
        },
        staleTime: SECTION_EVENT_SUMMARIES_STALE_MS,
        gcTime: 5 * 60_000,
        retry: false,
      });
      if (!scope.isCurrent() || !owned.owner.isCurrent()) throw new SessionChangedError();
      return owned.result;
    } finally {
      if (owners.get(key) === scope) owners.delete(key);
    }
  });
}
