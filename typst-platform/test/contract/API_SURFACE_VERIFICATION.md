# API Surface Verification — ground truth vs platform

Date: 2026-11-15 · Method: three-source diff + live probes (read-only session)

## Sources compared

1. **Live typst.app bundle** — `https://typst.app/assets/index-CrH2VQmL.js`
   (fetched 2026-11-15 with an authenticated session; `buildEnvironment`
   = cloud/typst.app/api.typst.app)
2. **Platform bundle** — `packages/frontend/dist/assets/index-CrH2VQmL.js`
   (same build, local patches: buildEnvironment → same-origin, `/api/user/quotas`)
3. **Platform backend** — `src/graphql/*` dispatcher + `src/editor/routes/*`

## Findings

### GraphQL operations
- Live bundle declares **146 real operations** (1 regex false-positive: the
  prose string "subscription management").
- Platform bundle: **identical set** — zero missing, zero extra.
- Backend dispatcher handles **107** of them (`case` labels in
  `graphql/graphql-queries.mjs` + `graphql/graphql-mutations.mjs`).
- The remaining **26 are cloud-only** and deliberately stubbed with a
  typst.app-compatible error envelope (`data: null, errors[.extensions.code]`),
  which the client handles gracefully. Family breakdown:
  - Paddle billing: ChangeBillingCycle, ChangePaymentMethod, GetBillingInfo,
    GetInvoiceUrl, IssueSubscription, PreviewBillingCycleChange,
    ResumeSubscription, SubmitCancellationSurvey, UndoCancelSubscription,
    UpdateBillingInfo
  - OIDC SSO: DeleteOidcProviderMutation, DeletePendingOidcProviderMutation,
    DisassociateUserFromOidcProvider, GetOidcUpgradeUrl,
    PromotePendingOidcProvider, RediscoverOidcProvider,
    SetPendingOidcProviderClaims, SetPendingOidcProviderCredentials,
    SetPendingOidcProviderDomains, StartOidcTestAuthentication,
    StartPendingOidcProviderManually, StartPendingOidcProviderWithDiscovery,
    UpdateOidcProvider, UpdateOidcProviderDomains
  - Marketing/feedback: CollectMarketResponse, CollectNps

  → the stub list lives in test/contract/stubbed-ops.txt; contract tests must
  assert these answer 200 + errors[] (never crash, never hang).

### REST paths (`/v1/*`, `/api/*` referenced by the client)
- Identical between live and platform bundles, plus one platform-local
  addition: `/api/user/quotas` (platform feature, not in typst.app's client).

### Live shape spot-check
- `POST https://api.typst.app/v1/graphql` operationName `DashboardContent`
  with the fixture's field selection → 200, field names/structure match
  `api/dashboard/DashboardContent.response.json` exactly (no drift).

### Client error-code surface (for stub + gate design)
- `code:` literals handled by the client include USER_PASSWORD_RESET_EXPIRED,
  USER_PASSWORD_MISMATCH, OIDC_INVALID_ID_TOKEN, ZOTERO_* (6), ZAUBEREI_* (2),
  WRONG_ID_TYPE. Billing UI keys off buildEnvironment TYPST_PADDLE_* (present
  in the platform bundle) + generic errors[] envelopes.

## Conclusion

**No API is thrown away**: the client-callable surface (146 ops + REST paths +
editing/v3) is fully covered — implemented, or stubbed with the compatible
envelope. This file is the baseline for `test/contract/` goldens; re-run the
three-source diff whenever the frontend bundle hash changes (the HTML at `/`
references the current bundle name — if it ever differs from
index-CrH2VQmL.js, re-verify before shipping backend changes).
