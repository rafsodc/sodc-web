# Late section-save freshness (#650)

A section save can finish after its administrator has left the editor. Previously,
the editor's retired request guard returned before shared query invalidation. A
warm Home page and persistent navigation could therefore retain the previous
section name, including the section label on an upcoming event, despite a confirmed
successful save.

The save now refreshes its cached section projections independently of editor
ownership. It retires cached event summaries and uses authoritative server reads
for cached navigation, section lists/details, announcement preferences and access
groups. It does not invent reads for unvisited sections. Generated query keys,
including different spellings of an existing section ID, are retained exactly.
Disabled or static query observers are marked stale without forcing a read; this
condition is checked again at dispatch if cache notifications change it.

The refresh captures its session, authorization epoch and query client inside the
new mutation callback. A retained successful receipt keeps that original owner.
It cannot adopt a later account or authority state, including when synchronous
cache notifications change ownership during cancellation, invalidation or fetch
dispatch. The existing authoritative reader carries this fence through retries.
Pre-notification binding consumes the fetch's cancellation signal before its
query function runs. If the final observer leaves while an explicit refresh is
paused offline, that refresh is rejected and stays stale; it does not dispatch on
reconnection. This also applies to ownerless explicit refreshes. A later independent
refresh uses its own owner.

Only the current editor may refresh its local list, acknowledge the receipt,
discard its draft, close its dialog or navigate. A replacement editor keeps its
own unsaved draft. Releasing the original editor's busy state after an authority
change does not acknowledge the save; read-only recovery still needs current
authorization.
Save/recovery list reads publish local data or errors only while their editor
still owns the continuation. They use the editor's busy state, so retiring an
editor cannot leave its global list spinner behind. Changing the editor query
route clears its old error; a recovery attempted while reads are blocked shows
reload guidance without reading, acknowledging the receipt or discarding a draft.
List-load and delete errors have a separate list channel. Opening or cancelling
an editor does not erase a failed list load; a real reload, verified successful
list publication or explicit dismissal clears it. The empty-list placeholder can
coexist with that warning and must not be treated as a successful empty result.

Follow-up reads remain outside the one-shot mutation journal. A failed read does
not turn a confirmed save into an uncertain write or replay it. The existing
**Load saved change** action reads the server again and acknowledges only its
current receipt after successful recovery. Old-owner automatic work is refused
rather than queued for a later authorization gate to reopen.

The editor waits at most 30 seconds for the shared follow-up, including time
paused offline before an SDK request starts. Timeout retains the successful
receipt and draft, releases the current editor's busy state, and permits explicit
read-only recovery. The subsequent local list read retains its separate existing
30-second limit. Recovery also has a 30-second wait and releases its own
busy state on failure; its action is disabled while another editor wait is active.
Recovery uses a fresh, owner-fenced authoritative refresh rather than treating
generic invalidation's paused-read return as completed revalidation.
These limits stop waiting rather than cancel the reads. Owner-fenced background
cache work may finish after reconnection, but cannot then
acknowledge the save, discard a draft or navigate. A save attempted while reads
are already blocked is refused before creating a new mutation-journal entry, with
an ordinary not-saved message.

## Regression coverage

The integration fixture uses the installed Data Connect SDK, actual session and
draft journals, authoritative queries, Home and navigation components. Only the
underlying SDK transport and event-summary callable response are synthetic.
Unexpected external requests fail closed, and local validation runs with external
network access denied.

The primary case warms an accessible EVENTS section on Home, holds its rename,
leaves the editor, then releases the confirmed save. It requires the section
card, upcoming-event label and navigation link to update without revisiting the
editor. A separate real-invalidation control proves that the synthetic server can
provide the updated data even on the failing baseline.

Additional cases cover an ordinary save, a replacement editor's draft,
logout/account replacement, same-account authority changes and private-read
blocking, and read-only recovery after follow-up failure. Shared-reader tests
exercise cached/inactive projections and ownership changes during notifications
and pending work.
Follow-up tests also cover a departed Create without inventing ACCESS permission,
an open editor's failed refresh, ownership changes during its local list read and
error handling, blocked admission, and offline save/recovery timeouts.

This closes one concrete mutation-freshness gap. It does not establish every
mutation's integration with dependent views, close #650, claim a speedup, or
authorize deployment. Backend authorization, mutation payloads and draft storage
rules are unchanged.
