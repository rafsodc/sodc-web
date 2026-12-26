# #650: directory callable compression assessment

For the later implementation and completed offline A/B, see
[bounded directory response compression](650-directory-response-compression.md).
The assessment below records the earlier transport observations; it does not
establish that compression has been deployed.

This is an assessment of the existing directory transport, not an application,
configuration or deployment change. Compression and CORS preflight address
different parts of the wait: compression can reduce response-body transfer;
it cannot remove preflight, queueing or work completed before the response starts.

## What was observed

Ten natural directory POST responses across Production and Dev were observed as
identity responses, with no `Content-Encoding`. The Production SECTION bundle
was 67,906 bytes and its direct Refresh response 67,250 bytes; the corresponding Dev sizes were
1,798 and 1,111 bytes. These are observations of those requests, not an encoding
negotiation experiment. Request `Accept-Encoding` values were not retained, so
they do not establish which encodings reached the service or why identity was
selected. No roster contents or credentials are needed for this conclusion.

The earlier [directory measurements](650-member-directory.md) distinguish body
transfer from the whole request and from body-end-to-DOM readiness. Their
separate synthetic gzip cohort demonstrates a possible transfer difference,
not that deployed compression is enabled or that it removes the observed wait.

The fresh platform observations also separate these costs: warm Production POSTs
took about 2.0–2.4 seconds, while valid Production CDP response-received-event →
loading-finished tails were 18–117 ms. Compression can change body transfer and adds compression
work; it does not remove the preceding application/platform wait. Those tails
are not an isolated network benchmark or an upper bound for slower connections.
Invalid timestamp intervals are excluded from this comparison.

## SDK and platform boundaries

The locked server SDK is `firebase-functions` **7.2.5**. Its Gen2 `onCall`
implementation installs CORS, token checks and callable serialization. A normal
success becomes `{result: encode(result)}` passed to Express
`res.status(200).send(...)`; errors use an `{error: ...}` envelope. Express sends
an object through JSON serialization and calculates its byte length. Neither
path adds compression. Relevant installed source is
`lib/v2/providers/https.js` and `lib/common/providers/https.js` in that SDK, plus
Express `lib/response.js`. The public `onCall` options have no compression switch;
the handler's second parameter is a streaming proxy, not an Express response.
[Express response API](https://expressjs.com/en/4x/api/response/),
[callable protocol](https://firebase.google.com/docs/functions/callable-reference)

Current primary documentation does not promise automatic response compression
for this direct Gen2 callable route. Cloud Run documents adding gzip through an
application-facing proxy. Firebase Hosting's automatic gzip/Brotli statement
specifically describes uploaded files; it does not establish compression of an
authenticated, rewritten POST. This assessment does not claim that every
Google-managed frontend always leaves every response uncompressed.
[Cloud Run proxy example](https://docs.cloud.google.com/run/docs/internet-proxy-nginx-sidecar),
[Firebase Hosting capabilities](https://firebase.google.com/docs/hosting)

Compression middleware is a separate integration. It negotiates response
encoding, applies a size threshold and respects `Cache-Control: no-transform`.
Installing a package alone does not put it before the callable's response path.
A wrapper around the exported function would require separate review of both
HTTP behaviour and preserved deployment metadata; replacing `onCall` with an
ordinary HTTP handler would change its authentication and protocol boundary.
[Express compression middleware](https://expressjs.com/en/resources/middleware/compression/)

## A same-origin route is a separate option

Cross-origin callable JSON POSTs require CORS preflight. The supported client
`httpsCallableFromURL` API can target a callable through an exact same-origin
Hosting route while retaining SDK credential attachment, callable encoding and
error handling. That could remove the browser's CORS preflight for those calls;
it does not remove server token/access checks or establish response compression.
Changing the request to GET or `text/plain`, or dropping authentication, would
change the callable contract rather than preserve it.
[Callable protocol](https://firebase.google.com/docs/functions/callable-reference),
[SDK URL API](https://firebase.google.com/docs/reference/js/functions#httpscallablefromurl)

Such a trial must retain this repository's `sessionCallable.ts` invocation-time
session/read fences and keep the endpoint's business authorization unchanged.
An explicit Hosting rewrite must precede the SPA fallback and be checked for
the full forwarded path, POST/error handling and rollback behaviour. Hosting
supports POST/OPTIONS rewrites and never CDN-caches POSTs. Its documented
behaviour still does not prove that this dynamic response would be compressed.
No rewrite deployment is recommended or authorized by this assessment.
[Hosting rewrite rules](https://firebase.google.com/docs/hosting/full-config#rewrite-functions),
[dynamic cache behaviour](https://firebase.google.com/docs/hosting/manage-cache)

The new platform-log correlation limits the possible saving further. The first
OPTIONS request for each of the two endpoints in both environments coincided
with an AUTOSCALING instance start and startup-probe success on the same
instance; those OPTIONS took 1.46–2.14 seconds, versus 3–9 ms when warm.
Same-origin routing removes the browser preflight, not the container cold start:
without OPTIONS, the first POST may instead wait for that startup. Therefore
the observed first-preflight duration cannot simply be subtracted from the
journey, and this evidence supports no promised 1.7–2.7-second net saving.

## Bounded next experiment

Before selecting either change, retain sanitized timing boundaries for OPTIONS,
POST response start, body end and correct DOM. Record only request counts,
whitelisted encoding/length headers and byte/timing totals. Compare the current
route and a candidate separately; do not attribute a smaller body to faster
backend execution or combine a routing change with compression in one result.

For a compression prototype, use the real SDK HTTP entry path and client parser
with synthetic data, not only the SDK's `.run` shortcut. Check:

- Decoded success JSON, callable errors and status codes remain identical for
  compressed and identity responses. Negotiation, small-response fallback and
  compressed byte lengths are correct; an uncompressed `Content-Length` must
  not be sent for compressed bytes.
- Invalid/missing authentication, App Check policy and denied section access
  retain their existing outcomes and do not execute protected roster reads.
  Existing rate-limit and session-retirement behaviour stays intact.
- CORS and `Vary` entries are preserved when `Accept-Encoding` is added. Existing
  `private`, `no-store` and `no-transform` policies are respected; the directory's
  member/contact responses must not acquire a shared-cache policy.
- Streaming, disconnect and error paths remain unchanged; initially exclude
  streaming from compression rather than introduce buffering/flush changes.
- The discovered Function manifest retains its region, trigger, labels,
  bindings, invoker and resource options. Measure compression CPU and full
  request/readiness costs as well as bytes before proposing a rollout.

For a same-origin prototype, keep compression unchanged first. Verify SDK/session
fences, error/auth behaviour and routing with synthetic requests, then measure
whether OPTIONS disappears and whether total readiness improves. Any live trial,
new middleware, Hosting rewrite or deployment requires its own reviewed change.
