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
Ordinary ownerless refresh behavior is unchanged.

Only the current editor may refresh its local list, acknowledge the receipt,
discard its draft, close its dialog or navigate. A replacement editor keeps its
own unsaved draft. Releasing the original editor's busy state after an authority
change does not acknowledge the save; read-only recovery still needs current
authorization.

Follow-up reads remain outside the one-shot mutation journal. A failed read does
not turn a confirmed save into an uncertain write or replay it. The existing
**Load saved change** action reads the server again and acknowledges only its
current receipt after successful recovery. Old-owner automatic work is refused
rather than queued for a later authorization gate to reopen.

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

This closes one concrete mutation-freshness gap. It does not establish every
mutation's integration with dependent views, close #650, claim a speedup, or
authorize deployment. Backend authorization, mutation payloads and draft storage
rules are unchanged.
