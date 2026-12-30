# Final section ACCESS-link revocation regression (#650)

This test-only follow-up starts at accepted #773 source
`c432ae3e68896700906f1b423a659be4e51b42d2`. The five new cases pass on that
runtime. No new runtime defect or fix is claimed, and no deployment is needed
for these test/documentation changes.

The original [ACCESS-purpose removal cohort](650-section-access-removal-freshness.md)
started with `[ACCESS, BOOKER]`, so removing ACCESS updated the surviving link.
The additional branch starts with exactly `[ACCESS]` and must instead issue one
`RevokeUserGroupFromSectionForPurpose` with only the fixture section and
group IDs. An empty-purpose upsert does not satisfy the assertion.

## Fixture and assertions

`ManageSections.departedAccessRemoval.test.tsx` retains the actual manager,
Home, persistent navigation, section/event views, installed Data Connect SDK
and cache, generated references, callable wrappers, authoritative hooks,
invalidation and session/draft ownership. The seven existing scenarios remain;
five whole-link variants increase this file from seven to twelve cases.

The synthetic server separately tracks link existence and its purposes. A
successful revoke returns `sectionUserGroupPurposeLink_delete` and removes the
link from both section and navigation `purposeLinks` arrays. It does not leave
an empty-purpose row or remove the user's explicit group membership. Before
releasing the held mutation, the link still exists, ACCESS remains granted,
warm reads are reused and shared invalidation has not started.

The new cases cover:

1. Leave administration for already-warm Home before acknowledgement. After
   completion, Home/card/navigation visibility retires, the old summary cannot
   reseed the cache, and cache-preferring SDK queries show the absent link
   without another transport read. A direct event revisit is unavailable
   without another event-payload read or repeated mutation.
2. Reopen the already-warm event while revocation is held. Complete the write
   without navigating/remounting afterward; the mounted event must recheck and
   reach the unavailable boundary. The existing bounded two-second assertion
   is a DOM freshness check, not a latency or paint SLA.
3. Replace the originating editor with an unsaved Create Section draft. After
   completion and a 600 ms real-timer MUI exit observation in twelve 50 ms
   React `act` steps, the
   route, dialog, name/description and enabled Create action remain. The draft
   also survives subsequent SPA departure/return; it is never submitted.
4. Retire the session to signed-out before completion.
5. Replace it with another UID before completion. In both retirement cases,
   the synthetic server commits once, but the session-wrapped mutation rejects
   with `SessionChangedError`. No old follow-up read, callable, invalidation or
   replay may affect either client's cache, the old SDK query cache or the
   replacement session's draft.

Completion awaits the actual shared invalidation promise, not just transport
settlement. The booking-input/administrator-override cases remain in their
original BOOKER-preserving mode: an ACCESS-only starting link does not confer
the booking eligibility needed for those checks.

## Validation

Node 24.22.0, installed dependencies from the offline cache, and the repository
warning-output wrapper. OS policy denies external network access and cloud
credential-directory reads; identity, administrator claim, configuration and
final SDK/callable transport replies are synthetic.

- The extended journey file passes **12/12**, including the five new cases.
- Six related access/subscription/invalidation/summary/session suites pass
  **75/75**. This includes 42 cases across the three access-removal suites.
- Root lint and the TypeScript/Vite build pass. No live environment profile is
  copied; this local build is not a publication artifact. Full frontend
  coverage, Functions tests and real-browser acceptance were not rerun for
  this test-only change.
- Six serial planted faults are caught by the new final-link cases, with no
  overall test timeout or load error. Each runtime file is restored and
  hash-checked byte-exactly after its control:

| Fault | Relevant failures |
| --- | ---: |
| Send an empty-purpose upsert instead of revoke | 5 |
| Skip shared refresh after whole-link revoke | 3 |
| Disable the mounted navigation-loss recheck | 1 |
| Retain event summaries after section-access changes | 1 |
| Close the replacement editor after revoke | 1 |
| Drop the post-mutation session fence | 2 |

The failures identify wrong operation arguments, missing invalidation, stale
mounted headings/summary, a closed replacement dialog and a resolved obsolete
session operation respectively. They do not rely on an overall test timeout.

### Replacement-editor observation follow-up

The original replacement-editor test put its whole 600 ms wait inside one
`act`. That could batch a delayed close until the end of the wait, leaving an
exiting MUI dialog visible to the assertions. The observation now flushes React
between twelve 50 ms real-timer steps. This changes only the test.

Serial controls inject a close into the common post-write path, covering both
the BOOKER-preserving upsert and final-link revoke. The original wait misses
both cases at 100 ms and 300 ms; the revised wait catches both cases at 0 ms,
100 ms and 300 ms. Every caught control fails a dialog assertion, without an
overall test timeout or load error. Runtime and test files are restored
byte-exactly after each control. The unmodified twelve-case journey passes.
This remains a bounded observation: it does not cover arbitrary future
callbacks or guarantee that a close near the window's end finishes its exit.

The original archived patch includes all three PR files. Its new-document
block was appended last, whereas Git's canonical diff places it first. All
three file blocks are byte-identical and the stable patch IDs match; the
different whole-patch hashes reflect ordering, not an omitted document. The
original archives remain unchanged, and the follow-up evidence retains a
canonical Git patch and this comparison.

Setup records remain separate: an initial temporary-directory creation was
corrected; the first lint/build invocations could not locate `npm` in their
restricted command path and never reached those checks. A read-only lint of
the original checkout is excluded from the result. The successful lint/build
run targets this isolated branch. Existing MUI Tooltip diagnostics and the
Firebase mixed-import build notice remain raw; wrapper success is not a claim
that those diagnostics disappeared.

## Limits

This is offline client/SDK/DOM coverage, not JWT/App Check, Google RPC or live
server-authorization evidence. It adds no permission, verification, cache,
session, draft or application-runtime change. It proves neither cross-client
push nor live ordinary-member denial, and does not revise #773's qualified
Dev/Production acceptance or its failed timing diagnostics.

Failed refresh/retry, alternate ACCESS/MODERATOR/status grants, aggregate
preferences, wider group administration and managed-ticket consumers remain
separate scope. #650's global mutation-freshness criterion remains open. The
new tests and controls make no performance-gain claim.

A separate [explicit membership-removal regression](650-explicit-membership-removal-regression.md)
checks the `UserGroupMemberships` entry point after departure, retaining this
section/group link and preserving authoritative administrator viewing. It does
not expand this cohort's historical live acceptance or cover every group
administration entry point.
