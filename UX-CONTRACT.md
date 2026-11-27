# UX contract: merchant overview

| Behavior | UI consequence | Source |
|---|---|---|
| Merchant data must be tenant-isolated | The browser reads only through Supabase RLS and displays only the rows returned for the signed-in session. | `docs/architecture.md`; existing `public.payments` RLS policy |
| A browser cannot mark a payment successful | No payment mutations or status controls appear in this milestone. Status text comes from the database row. | Project brief, sections 7, 8, and 23 |
| No fabricated balance or total | Overview labels figures as derived from the latest 100 visible records. It does not show an available settlement balance. | Project brief, sections 6, 11, and 19 |
| KES and integer Postgres amount | The UI formats the existing `bigint` amount with the row currency; provider settlement and fee calculations remain unimplemented. | Existing `public.payments.amount` and `currency` constraints |
| Empty and failure states need direction | Empty states explain what is missing (no workspace yet, pending invite, payments not enabled); errors use generic recovery text rather than exposing raw database details. | `docs/architecture.md`; Supabase RLS |
| Live financial processing is not enabled | Public setup copy must state that payments are not currently enabled until the trusted backend and provider integration are operational. | Project brief, sections 8, 26, 30, and 32 |
