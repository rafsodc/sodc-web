import { hashKey, type Query, type QueryClient } from "@tanstack/react-query";
import type { DataConnect, QueryRef } from "firebase/data-connect";
import { getSectionsForUserRef, listSectionsRef, getMyAnnouncementPreferencesRef, getSectionByIdRef, getUserAccessGroupsRef } from "@dataconnect/generated";
import { captureDataConnectRefreshOwner, dataConnectQueryKey, DataConnectReadSupersededError, refreshDataConnectQuery } from "./authoritativeDataConnect";
import { removeSectionEventSummaries } from "./sectionEventSummaryCache";

const SECTION_PROJECTIONS = { GetSectionsForUser: getSectionsForUserRef, ListSections: listSectionsRef,
  GetMyAnnouncementPreferences: getMyAnnouncementPreferencesRef, GetUserAccessGroups: getUserAccessGroupsRef };

/** Capture only inside a new runOnce callback. A retained receipt must keep its
 * original account, authority epoch and query client, rather than adopt a remount. */
export function captureSectionSaveRefresh(client: QueryClient, dc: DataConnect) {
  return { client, dc, owner: captureDataConnectRefreshOwner() };
}
export type SectionSaveRefresh = ReturnType<typeof captureSectionSaveRefresh>;

/** Refresh shared projections after a confirmed save independently of its editor.
 * Only cached readers are refreshed; summaries retire even if a later read fails.
 * Explicit authoritative reads keep the original owner through synchronous cache
 * notifications, SDK dispatch and retries. An invalidation that recaptures the
 * current session could otherwise read on behalf of a replacement account. */
export async function refreshSavedSection({ client, dc, owner }: SectionSaveRefresh) {
  owner.assertCurrent();
  const refs = client.getQueryCache().getAll().flatMap(query => {
    const [name, variables] = query.queryKey;
    let ref: QueryRef<unknown, unknown> | undefined;
    if (name === "GetSectionById" && variables && typeof variables === "object" &&
      "id" in variables && typeof variables.id === "string") ref = getSectionByIdRef(dc, { id: variables.id });
    else if (typeof name === "string" && Object.hasOwn(SECTION_PROJECTIONS, name) && variables == null) {
      ref = SECTION_PROJECTIONS[name as keyof typeof SECTION_PROJECTIONS](dc);
    }
    // Keep exact generated keys (including UUID spelling); never invent a cold
    // read or execute a cache marker with an unrelated argument shape.
    return ref && hashKey(dataConnectQueryKey(ref)) === query.queryHash ? [{ ref, query }] : [];
  });
  removeSectionEventSummaries(client);
  owner.assertCurrent();
  // Match ordinary invalidation: disabled/static observers become stale without
  // forcing their private reader. Re-check after synchronous notifications too.
  await Promise.all(refs.map(async ({ ref }) => {
    owner.assertCurrent();
    await client.cancelQueries({ queryKey: dataConnectQueryKey(ref), exact: true });
    owner.assertCurrent();
    await client.invalidateQueries({ queryKey: dataConnectQueryKey(ref), exact: true, refetchType: "none" });
    owner.assertCurrent();
  }));
  owner.assertCurrent();
  const readable = (query: Query) => client.getQueryCache().get(query.queryHash) === query && !query.isDisabled() && !query.isStatic();
  await Promise.all(refs.filter(({ query }) => readable(query)).map(({ ref, query }) =>
    refreshDataConnectQuery(client, ref, {
      session: owner.session,
      assertCurrent: () => {
        owner.assertCurrent();
        if (!readable(query)) throw new DataConnectReadSupersededError();
      },
    })));
  owner.assertCurrent();
}
