---
slug: /architecture
---

# Architecture

managr is a Next.js App Router application. The browser talks to React Server Components and server actions. SQLite is opened on the server only.

```
src/domain        pure rules, no database, no React
src/db            Drizzle schema, SQL migration, connection, sample seed
src/server        queries, view JSON, and server actions
src/client        TanStack Query keys shared by the server and the browser
src/app           routes, including GET /api/views/[name] and POST /api/tools
src/components    layout, forms, and screens
src/i18n          German and English catalogs, labels, and phrase translation
src/content       curated source register and the explanations behind screens
docs/             notes published by the Docusaurus site
website/          published site; marketing page, docs served at /docs
ios/              native SwiftUI client and its XcodeGen project
data/managr.db    created on first launch (gitignored)
data/uploads      document files (gitignored)
```

## Boundaries

- A rule that can be wrong in euros, dates, or legal effect lives in `src/domain` and has a test in `tests/`.
- React does not reimplement VAT, reserve, social insurance, or deadlines. It renders what the domain returns.
- Only `src/db/client.ts` opens the database. Server actions call `getDb()`.
- Journal lines are inserted by `src/server/posting.ts`, which refuses anything `journalImbalance` rejects.
- Client components receive plain objects. They may import a server action and a view type. They do not import `src/db` or `src/server/queries.ts`.

## Money and time

Persisted money is integer cents. A euro input is parsed by `parseEuroToCents` (German and plain decimal forms). Dates are `YYYY-MM-DD` strings. Date arithmetic uses UTC so a timezone cannot shift the calendar day.

## Database

`src/db/migrations/0001_init.sql` is the initial schema applied at startup. `src/db/migrations/0003_multi_company.sql` adds per-company books, and `0007_projects_analytics.sql` adds projects, task types, and the project link on tasks and time. `src/db/schema.ts` is the Drizzle map of that SQL. Change both together.

Every bookkeeping table carries `company_id`. The active company is the row with `companies.is_active = 1`; switching is a database write, so it applies to the whole local desk. `accounts` is one shared SKR03 chart, while journal entries, invoices, customers, people, time, documents, obligations, and legal records are filtered by the active company. Invoice numbers and posting source keys are unique per company. A printed or downloaded invoice uses the company stored on that invoice, not whichever company is active.

User-facing deletes are soft. Shareholders, policies, invoice drafts, salary changes, absences, projects, milestones, tasks, time entries, deadlines, documents, director contracts, and founder health cover carry `deleted_at`; migrations `0017_soft_delete.sql` adds the columns, every list and lookup filters `isNull`, and `src/server/trash.ts` lists and restores the rows. A deletion on a screen stores the last record in a cookie; `src/server/deletions.ts` reads it for the **Rückgängig** strip. Disconnecting a bank connection and replacing the lines of an edited draft stay hard deletes: one is a credential, the other is internal to the draft.

The first launch of an empty database loads the sample company Atelier Nordlicht UG. Deleting `data/managr.db` restores it. User data lives only in that file and in `data/uploads`.

Two saved copies, `data/managr.demo.db` and `data/managr.production.db`, can be swapped with the open `data/managr.db`. `bun run db:demo` and `bun run db:prod` load a copy; `bun run db:demo:set` and `bun run db:prod:set` save the open database into a copy. `bun run db:prod:init` creates a clean production database with the schema and chart of accounts but no sample books. Production only accepts `db:prod:set` without `--from` while it is already active, and the script refuses a demo or sample database, so production never starts from demo books. `data/managr.active` records which copy is open, and `bun run db:status` shows it. Switching copies the open database back to its saved copy first, so stop the desk before switching and start it again afterwards. Uploads are not copied and stay shared in `data/uploads`.

## People and the org chart

**Personen** holds the employment record of each person, including the manager. `employees.manager_id` is a self-reference added in `0009_org_chart.sql`; a person without one sits at the top. The manager is chosen on the person's **Beschäftigung** tab, and the save refuses a self-reference or a line that would loop.

**Kontaktpersonen** are the opposite case: people at a customer who are not employed by the company. They live in `contacts` (migration `0019_contacts.sql`) with an optional `customer_id`, a name, role, and contact details, and are edited in the customer's detail panel. They are not people, never enter payroll or the org chart, and have no social-insurance estimate. A time entry names an employee through `time_entries.employee_id` or a contact through `time_entries.contact_id`, never both. Removing a contact is a soft delete, so an old entry still shows the name; `read_contacts`, `save_contact`, and `delete_contact` expose the same records to the assistant and MCP clients.

**Organigramm** sits on the **Personen** page. `peoplePageView` in `src/server/views.ts` combines the employment list with `orgView`, which builds the tree. `src/domain/org.ts` sorts each level by name, leaves people with an end date out of the tree, and breaks an existing loop at its lowest id so the page still renders. A manager outside the active company leaves the person at the top. Nothing in the org chart is posted to the journal. `read_org` exposes the same tree to the assistant and MCP clients.

## Projects and analysis

`projects` is the one place that ties a customer, tasks, and booked time together. A project has a status (`active`, `paused`, `done`) and a start and end date. Tasks and time entries point at a project; a time entry also carries its own task type, so time without a task still lands in the analysis. A task type is the kind of work (`development`, `design`, `planning`, `research`, `documentation`, `meeting`, `communication`, `admin`, `other`). `src/domain/analytics.ts` classifies the first four as productive and the rest as unproductive; the bucket never changes what was booked.

`/projects` maintains projects and shows the time, tasks, and deliverables on each one. `/analytics` reads `analyticsView` in `src/server/views.ts`: time per project, project starts and completions in the chosen year, the monthly productive/unproductive split, task types, the people and customers behind the time, and open and completed deliverables. Project starts and completions are events in the chosen year; "in progress" and "paused" are the state today. `read_analytics` and `read_projects` expose the same views to the assistant and MCP clients.

`/analytics/report` is the printable customer report. It is a server render outside the app shell, like the invoice print route, and uses the same `analyticsView` with an optional `customer` filter. The **Als PDF drucken** button opens the browser print dialog, where the report is saved as a PDF. There is no server-side PDF file and nothing is sent to a customer.

## Hourly rates

A time entry has two separate texts. `time_entry_activities` holds the activity lines in their stored order; each activity becomes its own position on a customer invoice. `time_entries.memo` is the internal note: the Time screen shows it, and it must never be printed for a customer. The add form and the entry panel give every activity its own textarea, so a line break is a real stored activity. `0018_time_entry_activities.sql` creates the table, and `bun run db:time-activities` is the one-time move that split an old memo into activities, cleared the memo, and wrote a backup first.

`0020_invoice_line_activities.sql` adds `invoice_lines.time_entry_id` and `time_activity_id`. `invoiceTimeActivities` in `src/server/views.ts` builds the picker on the invoice form; `billedTimeActivityIds` in `src/server/queries.ts` hides what a live draft or issued invoice already carries. `saveInvoice` checks the links in `reviewInvoiceTimeLinks` and refuses an activity that another invoice already bills. The line keeps the activity text and rate as they were when the invoice was written, so later changes to time do not rewrite an issued invoice. Positions from time sort by their day: newest first by default, oldest first when `app_settings.invoice_line_order` says so. Hand-typed lines have no day and keep their order at the end.

`0023_invoice_line_grouping.sql` adds the grouping: `app_settings.invoice_line_grouping` is the desk-wide default (`none` or `date`), and `invoices.line_grouping` overrides it for one invoice, with `NULL` following the setting. `resolveInvoiceLineGrouping` and `groupInvoicePositions` in `src/domain/invoice.ts` resolve and group the positions. The form preview and the printed document render the same groups; hand-typed lines have no day and form an "Ohne Datum" group at the end.

`sharedHourlyRateCents` in the same module finds the one rate when every position is time-derived (`entryDate` set) and uses the same net unit price. The document then prints **Stundensatz: …/h** once and drops the unit price from each line; mixed rates or a hand-typed line keep the full price columns.

`0022_invoice_letters.sql` adds the human letter to `invoices` and the reusable `invoice_templates` table. `src/domain/invoice-letter.ts` holds the fields, the built-in standard template, and the placeholder fill for `{betreff}`, `{betrag}`, `{frist}`, and `{faellig}`. `invoice_templates` is scoped to the active company; `/settings` creates, updates, and deletes a template, and the invoice form loads one into editable fields. The invoice stores its own copy in `letter_subject`, `letter_salutation`, `letter_intro`, `letter_payment`, `letter_closing`, and `letter_signature`, so a later template change never rewrites an invoice. `InvoiceDocument` renders the letter when any of those fields is set and the plain invoice otherwise; the print page and the form preview use the same component.

`companies`, `customers`, `projects`, and `time_entries` each carry a nullable `hourly_rate_cents` (migration `0016_hourly_rates.sql`). `NULL` means "inherit". `src/domain/rates.ts` resolves the most specific stored rate — entry, project, customer, then the company default — and values booked minutes at it. `/settings` writes the company default, `/customers` the customer rate, `/projects` the project rate, and the **Zeit** add form and entry panel write the entry rate. `timeViewForRange` and `projectsView` add the effective rate and value to their output, and `set_hourly_rate`, `save_customer`, `save_project`, `add_time`, and `update_time` expose the same fields to the assistant and MCP clients. Nothing here posts to the journal. `update_time` changes an existing entry in place, so moving a block to another project does not delete and recreate it.

## Collaborations, the customer portal, and the credential vault

`/handovers` is the live collaboration workspace for one customer. A collaboration is continuously editable: projects, documents, invoices, tasks, and customer updates can be added or removed at any time. The customer reads the current state from a tokenized portal, not from a one-time package. `/vault` stores the project credentials that can travel with an optional snapshot.

`handovers` carries `active`, `paused`, `completed`, or `archived`; only `archived` is read-only. `handover_projects` links any number of projects to the collaboration. `handover_items.project_id` places a document in one project; `NULL` means the document belongs to the overall collaboration. `handover_updates` is the customer-facing activity feed; `visible` controls whether an update appears in the portal. `handover_events` remains the internal append-only audit trail.

The customer link is a random 32-byte token in `handovers.share_token`, enabled by `share_enabled`. A link can have an optional scrypt-hashed passphrase and an expiry date. `src/server/share.ts` owns the token, passphrase hashing, and the signed HTTP-only portal cookie; `data/.share-key` signs the cookie and must be backed up with the database. `src/server/portal.ts` checks the token, expiry, and cookie. The portal is read-only and lives under `/portal/[token]`; the dashboard shows the collaboration state, project cards with progress, recent updates, overall documents, and invoices. `/portal/[token]/projects/[projectId]` shows one project's tasks, documents, and updates. `/portal/[token]/documents` shows the overall documents, and `/portal/[token]/documents/[id]` streams a linked document only after the same token and passphrase check. The desk and the customer never share a login; the link is the capability.

The vault is unchanged: `vault_entries` holds a label, username, URL, notes, and an AES-256-GCM ciphertext. The key is `data/.vault-key`, created on first use with owner-only permissions, so a copy of `managr.db` alone does not reveal a secret. A list view returns only `secret_hint` (the last four characters); `revealVaultSecret` is the one server action that returns plaintext, and no tool can read it. Credentials are internal: they can be included in an archive snapshot, but the customer portal never shows them.

Issuing an invoice renders its printable PDF with `src/server/invoice-pdf.ts`, stores it as a document with `documents.source_invoice_id`, and attaches the invoice and PDF to a live collaboration for the customer/project. The collaboration is reused while it is active or paused; a completed or archived one is left untouched. The handover keeps `customer_id` and `origin = 'invoice'` so the screen can explain why it exists. Draft invoices and invoices that do not pass the e-invoice checks still render; the PDF path deliberately does not require XRechnung validity.

`bun run db:invoice-handovers` backfills invoices issued before the feature. It walks every finalized invoice in the active database, creates the missing PDF document, and attaches it to the matching active collaboration. It is idempotent. A PDF or collaboration problem never turns a successful invoice issue into a failed action; the script repairs it later.

An archive snapshot is still available from the collaboration screen, but it no longer locks anything. `src/server/handover.ts` writes the encrypted package and the self-decrypting HTML dossier; the collaboration stays editable. `src/server/handover-dossier.ts` owns the offline explorer. A package is one JSON envelope encrypted with PBKDF2-HMAC-SHA256 (600,000 iterations, random 16-byte salt) and AES-256-GCM (random 12-byte IV, authenticated tag); the passphrase is never stored. The dossier embeds the envelope, decrypts it in the browser with WebCrypto, renders every payload string with `textContent`, limits links to `http`/`https`, and uses a CSP that forbids network access. `/handovers/[id]/package` and `/handovers/[id]/dossier` serve the snapshot; both record a `downloaded` event.

Importing a package creates a new project in the active company, copies tasks, documents (under `data/uploads`), credentials (re-encrypted with the local key), notes, updates, and invoice snapshots as evidence. An invoice snapshot never enters the invoice register or the journal, so a received collaboration cannot rewrite the books. The package ciphertext hash is stored as `source_ref`, and importing the same package twice is refused. Importing a package is deliberately not a tool because it needs the passphrase.

`read_vault`, `read_handovers`, and `read_handover` expose the masked desk views to the assistant and MCP clients. The read tools never return the portal token, passphrase hash, or plaintext credential. The portal itself has no tool and no write path; the customer can only read the collaboration.

## Milestones

`milestones` is deliberately not scoped to a company: the page compares goals across the whole desk. `milestone_companies` links a goal to any number of companies; no row means the goal applies to the group as a whole. `/milestones` reads `milestonesView` in `src/server/views.ts`, which adds the linked companies, the overdue flag, and the effective progress. `src/domain/milestones.ts` holds the filters, quarter grouping, and the analysis by status, category, company, and quarter; `read_milestones`, `save_milestone`, and `delete_milestone` expose the same data and rules to the assistant and MCP clients. A milestone never posts to the journal and does not change the books.

## Founder pay records

Three records sit beside the existing payroll and shareholder data:

- `director_contracts` on the person screen stores the written managing-director contract. `src/domain/director-contract.ts` picks the current contract, refuses a retroactive signing date in the server action and the MCP tool, and lists the contract and salary-change warnings.
- `shareholder_loans` and `shareholder_loan_movements` on the company screen store a financing arrangement with a shareholder. `src/domain/shareholder-loan.ts` computes the outstanding principal and the suggested interest; `src/domain/postings.ts` posts drawdowns, repayments, and interest through the same journal.
- `founder_health` stores the managing director's private or voluntary statutory cover, the premium, and the Statusfeststellungsverfahren. `src/domain/founder-health.ts` builds the reminder list. The premium is never a payroll line.

The person view and the company view expose these records to the screens. The same data is reachable through `read_person`, `read_company`, `save_director_contract`, `save_founder_health`, `add_shareholder_loan`, and `record_shareholder_loan_movement`.

## Tax returns

`/tax` reads `taxView` in `src/server/views.ts`, and `/tax/[id]` reads `taxFilingView`. `src/server/tax-filings.ts` is the only module that calculates a filing, stores its snapshot, runs the checks, and records a manual submission. `src/domain/tax-filing.ts` holds the periods, due dates, status machine, and checklist; `src/domain/elster-format.ts` holds the figure export and the VAT advance upload.

`tax_filings` stores the frozen figures (`figures_json`), their SHA-256 (`figures_hash`), the last checks, and the status. `tax_filing_events` is append-only. `elster_settings` holds the environment, Hersteller-ID, product name, privacy acknowledgement, and reserved certificate columns; no certificate or PIN is stored yet. `elster_transmissions` records a manual filing with its ticket and optional protocol file under `data/elster/<company>/<year>/<filing>/`.

`GET /tax/[id]/export?format=xml|csv|json` renders the file on demand. XML exists only for the VAT advance return and is the data part accepted by Mein ELSTER; it is not an ERiC transmission. CSV and JSON are a checkable data copy for the annual returns. `GET /tax/[id]/protocol/[transmissionId]` returns a stored manual protocol. No route sends anything to ELSTER. A submitted return is corrected, not reopened; a draft can be soft-deleted and restored from the trash.

The assistant and MCP expose `read_tax_filings`, `read_tax_filing`, `prepare_tax_filing`, `calculate_tax_filing`, `run_tax_checks`, and `save_tax_note`. There is deliberately no release or transmit tool: a filing needs a human confirmation, and the PIN would never be readable by a tool.

## Money flow

`/cashflow` reads `cashflowView` in `src/server/views.ts`. It combines the invoices of one calendar year with the year's journal rows: billing and payment status, then `moneyFlow` from `src/domain/money-flow.ts` splits gross revenue into purchases, net wages, wage tax, social insurance, VAT payable, corporate tax, solidarity surcharge, trade tax, and profit after tax. The domain function keeps the slices reconciled; a VAT credit or a loss becomes extra funding instead of a negative band. The view also walks the VAT chain, groups actual bank movements by posting source, and counts the VAT and wage-tax returns marked done. Corporate and trade tax remain the same planning estimate as the ledger. `read_cashflow` exposes the view to the assistant and MCP clients.

## Bank (Qonto and FinTS)

`/bank` reads `bankView` in `src/server/views.ts`. `bank_connections` stores one connection per provider and company, discriminated by `provider`. Qonto keeps its sign-in, secret key, environment, and optional sandbox token; a FinTS connection keeps the Bankleitzahl, the bank's FinTS endpoint, the user ID and PIN, the product registration, and the bank's `bankingInformation` so later syncs skip the initial synchronization. `bank_accounts` and `bank_transactions` are a local cache filled by `src/server/bank.ts`; the pure mapping, period summary, totals, sync window, and error text live in `src/domain/bank.ts` (Qonto) and `src/domain/fints.ts` (FinTS).

`src/server/qonto.ts` is the only module that calls `https://thirdparty.qonto.com/v2` or the sandbox. It sends the raw `sign-in:secret-key` authorization header, paginates transactions, and asks for completed, pending, declined, and reversed rows. `src/server/fints.ts` is the only module that imports `lib-fints`; it synchronizes once to load the accounts, then reads balances and statements over FinTS 3.0 PIN/TAN with the PIN only. Statements are pulled in 90-day chunks because a bank caps one request, and the bank's `bankingInformation` is persisted after each sync.

The first sync reads twelve months. Later syncs overlap by one day so a late booking is not missed. The Qonto transaction date is the Berlin calendar day of `settled_at`, then `emitted_at`, then `created_at`; a FinTS booking uses the entry date with the value date kept alongside. Account balances are refreshed on every sync. A PIN or secret is never returned to the browser; the view exposes only the last four characters. Disconnecting deletes the connection, which cascades to the local accounts and transactions.

The bank page is display-only. No bank row goes through `src/server/posting.ts`, and the journal stays the source for the books. The same view is available to the assistant and MCP clients as `read_bank`. The connections are created and removed on the screen; no tool receives a key or PIN. A bank CSV import is still on the roadmap.

## Source register and explanations

`src/content/sources.ts` holds two curated datasets. `sources` is the register: a stable id, a German and English title, publisher, kind, note, and one official https URL. `guides` maps a screen to a summary, sections, and the source ids it cites. The info column on the screens reads a guide through `guideById`; the `/sources` page groups the register by domain and filters by query, domain, or topic.

The file is typed and tested: every domain comes from the URL, every referenced source id resolves, every source is used by at least one guide, and every source belongs to exactly one domain group. It has no database table and no network access. The text explains a rule and links to the authority; it is not generated legal advice.

`read_guides` and `read_sources` expose the same data to the assistant and MCP clients. They accept `locale` (`de` or `en`) and optional topic, query, or domain filters. They work when `MANAGR_WEB=0`, because the register is local. A guide result is reference material, never a posting.

## Request flow

A screen does not open SQLite. `src/server/views.ts` builds the JSON for that screen from `src/server/queries.ts`, scoped to the active company. The server page puts that JSON into a TanStack Query cache with `Hydrate`. The client screen reads the same key with `useView`, and refetches `GET /api/views/[name]` when the cache is stale. Query keys live in `src/client/query-keys.ts`. Switching companies reloads the page because the cache keys do not carry the company id.

Mutations stay server actions in `src/server/actions.ts`. After a write they call `revalidatePath`, and the form invalidates the `view` query cache so the open screen refetches. Issued invoices, payments, expenses, payroll, reserve movements, and voids all go through a posting builder in `src/domain/postings.ts`. The printable invoice stays a server render and is not a query.

`GET /invoices/[id]/xrechnung` renders an XRechnung 3.0.2 UBL document from the invoice's company, the customer, and the invoice. The rules live in `src/domain/xrechnung.ts`. The XML is not stored. The customer's `kind` (`business`, `public`, or `private`) selects the BT-10 rule: a public customer needs a Leitweg-ID with valid MOD 97-10 check digits, a business customer without a reference gets `-` written at render time, and a private customer needs no e-invoice.

`GET /invoices/[id]/zugferd` renders the same invoice as a ZUGFeRD 2.4 PDF/A-3: a human-readable PDF with the EN 16931 CII XML embedded as `factur-x.xml`. `src/server/zugferd.ts` maps the shared XRechnung input onto the Factur-X Comfort profile and refuses a file when the rendered totals differ from the stored cents. `src/server/zugferd-pdf.ts` is the PDF template: it paginates every line, repeats the summary only where it fits, and embeds IBM Plex Sans from `@expo-google-fonts/ibm-plex-sans` so the PDF/A file carries its own glyphs. The PDF is not stored.

The check button calls the `checkInvoiceXRechnung` server action. `src/server/validator.ts` posts the rendered XML to `VALIDATOR_URL` (the Compose validator, or `127.0.0.1:8090` for `bun dev`). `src/server/validator-report.ts` turns the KoSIT report into a verdict and a message list. It is a pure function with a test; the HTTP call is not cached and nothing is written to the database. The same check is the read-only `check_xrechnung` tool, so MCP clients and the assistant can inspect an invoice without sending it.

`src/server/payloads.ts` validates the invoice and manual-journal JSON. `src/server/people.ts` maps a person onto the social-insurance estimate. `src/server/files.ts` writes uploads under `data/uploads` and refuses a stored name that leaves that directory. `src/server/invoice-math.ts` is the only place that turns stored invoice lines into net, VAT, and open amounts.

## Assistant and MCP

`src/server/tools.ts` is the only tool registry. A tool has a name, a description, a Zod input schema, and a run function. Read tools call the view builders in `src/server/views.ts`, so the assistant sees the JSON a screen sees. The read set covers every screen, including `read_org` for the org chart and `read_guides` / `read_sources` for the source register in `src/content/sources.ts`. Write tools call the same domain builders as the server actions and post through `src/server/posting.ts`; the books stay append-only and corrections stay reversals. `src/server/tools.ts` does not import Next.js and is tested on a temporary database.

`src/app/api/mcp/route.ts` serves the registry as an MCP server. It uses the SDK's Streamable HTTP transport in stateless mode with JSON responses, one POST per request. It is a route in the same Next process, not a second server and not a second port. It is reachable only on this computer while the desk runs.

The in-app assistant uses the same `runTool`. `src/app/api/assistant/route.ts` validates the conversation and streams newline-delimited events from `streamAssistant` in `src/server/assistant.ts`. That module resolves the model from `src/server/opencode.ts` or from `MANAGR_AI_BASE_URL`, `MANAGR_AI_MODEL`, and `MANAGR_AI_API_KEY`, asks an OpenAI-compatible endpoint with `stream: true`, accumulates tool-call deltas, executes each call with `runTool`, and yields `tool` and `tool_result` events with a capped copy of the data for the panel. The widget in `src/components/assistant.tsx` parses those lines, shows each step, renders an invoice or payroll card from the result, and invalidates the view cache after a write. It never executes a tool itself. `src/components/assistant-provider.tsx` owns the messages, the open stream, the draft, and the model choice in the root layout, above the routes: a client navigation unmounts only the panel, not the request, and the panel reopens with the same stream and roadmap. A full reload still ends the browser connection; the saved history and draft remain and the last question can be retried. Before the first desk tool, the model calls `update_plan`; `src/server/assistant.ts` turns it into a `plan` event instead of a visible tool step, and `src/domain/assistant-plan.ts` merges later calls so added, changed, and dropped steps keep their marker and reason. The resulting roadmap is stored on the assistant message and rendered above the steps. Before a write, `src/server/assistant.ts` stops at an approval gate in `src/server/approvals.ts`: the panel lists the proposed changes with their action and inputs, and `POST /api/assistant/approve` resolves the gate with the accepted call ids. A rejected call becomes a rejection result for the model; only approved calls reach `runTool`. Read tools and briefings run without a prompt. Each prompt and answer stores details beside its text: local time, model and provider, endpoint, MCP server, tool-call count, and status. The last user message can be retried: the client sends the conversation up to it again, keeps the user message, replaces the old answer, and stores the retry count and time in that message's details. The answer is rendered through `src/components/markdown.tsx`, a small reader in `src/client/markdown.ts` that turns the model's Markdown into React without accepting HTML; an unpaired marker stays visible while the text streams. It reads bold, italics, strikethrough, inline code, links, lists, task lists, tables, quotes, headings, and code blocks. The panel stores the last 40 messages in the browser's local storage through `src/client/chat-history.ts`, so a reload restores the conversation, and **Neu** removes the entry. A provider that ignores `stream` is handled as a plain JSON completion. A GET on the route reports whether a model is configured, without the key. See `docs/MCP-ASSISTANT.md`.

`src/server/opencode.ts` reads the local opencode CLI (`opencode api get /api/model`, `/api/provider`, `/api/credential`, `/api/model/default`) and caches the result for a minute. `GET /api/assistant/models` returns the providers and the chat models with tool support that can be reached over the OpenAI chat-completions protocol. The widget shows them as two searchable fields and sends the choice with each message; the route resolves it again, so the browser cannot redirect a request to an arbitrary endpoint. The provider credential is read on the server and never leaves it, and it is not persisted by managr. The environment variables remain the fallback when opencode is not installed, which is the normal case in the Docker image.

The repository's `.opencode/opencode.json` registers `managr-mcp` at `/api/mcp` and denies every other MCP server through `mcp.use` policies, so the opencode service in this checkout does not connect unrelated MCP servers from the user's global configuration. managr's own assistant does not use opencode MCP tools at all: the model receives `openAiTools()` from `src/server/tools.ts`. The assistant route also drops empty tool-only turns and older turns before the model call, and accepts a restored history without rejecting it; a rejected body logs the failing field.

`src/server/web.ts` adds `web_search` and `web_fetch` to the same registry. A search asks DuckDuckGo's HTML endpoint, falls back to Bing, or uses a SearXNG endpoint from `MANAGR_WEB_SEARCH_URL`; a fetch resolves the host, refuses loopback and private addresses, follows at most five checked redirects, caps the body at 2 MB, and returns extracted text plus email addresses. Both cache for five minutes. `MANAGR_WEB=0` removes the two tools from `enabledTools()`, so the assistant's tool list, the MCP server, and `runTool` no longer see them. The tools are read-only and do not touch the database. A page is untrusted input: the system prompt forbids following instructions from it.

## iPhone client

`ios/` is a native SwiftUI client for the same desk. It does not open SQLite and keeps no copy of the books. Reads go to the existing `GET /api/views/[name]` route, so the phone receives the same JSON a screen receives. Writes go to `POST /api/tools` in `src/app/api/tools/route.ts`, a plain JSON facade that calls `runTool` and returns `{ ok, data }` or `{ ok, error }`. It is the same registry, Zod validation, domain builders, and `src/server/posting.ts` journal as the MCP endpoint and the assistant.

Server actions are not used by the phone. Their ids are build artifacts and the body is React Flight encoded, which is not a stable API for a native client. The iPhone never writes through a second code path: `runTool` is the one contract.

The app has its own connection screen and stores only the desk address and language in `UserDefaults`. It does not cache the books; every screen fetches from the desk. `Info.plist` allows local-network HTTP through an ATS exception, and iOS asks for local-network access on the first request. Like `/api/mcp`, `/api/tools` has no authentication, so the desk and the phone stay on a trusted network.

The Xcode project is generated from `ios/project.yml` with XcodeGen. `ios/Managr/` holds the app: `App/` for the entry point and `AppState`, `Core/` for the HTTP client, models, and formatting, `Design/`, and `Features/` for the screens. Build, signing, and install are in `ios/README.md`.

## UI

`(app)/layout.tsx` hydrates the shell. The shell is a client component: sidebar from 768px up, bottom navigation below that. The invoice print route sits outside the shell. Screens, the mobile menu, invoice lines, and journal lines are client components. The page files stay server components so they can prefetch the view.

`/assistant` is the full-page form of the chat: the same client component as the floating panel with `variant="page"`, beside server-rendered status cards for the model picker, web search, the MCP endpoint, the tool count, and privacy. The page reads the shared `AssistantProvider` state, so the history card lists every write step with its add/update/delete type, time, and status while the same stream stays visible. That list has a search field, action and status filters, sorting, and grouping by area, action, or day. The tool card opens a searchable sidebar built from `enabledTools()`, with access filters and grouping by screen area or access. Both panels use `useDetailSidebarMode("assistant")` and `useWideLayout()`: inline they take the right column in place of the status cards, overlay they cover the page. The shell hides the floating button on that route.

The command bar opens from the sidebar, the mobile header, or `Cmd/Ctrl+K`. `commandView` in `src/server/views.ts` builds one index from the same list queries the screens use: navigation pages plus invoices, customers, people, projects and tasks, documents, deadlines, milestones, legal records, company records, and accounts. The browser caches `GET /api/views/command` with TanStack Query, filters page titles and entry text locally, and navigates to the record route or the tab that holds it.

Colors, type, and spacing are in `src/app/globals.css`. The layout is fluid and fills the viewport; there is no separate mobile site.

`invoices/layout.tsx` keeps the invoice list mounted while a nested route opens. From 1024px up the list is a sticky master pane and the selected invoice or invoice form fills the remaining width. Below that, a detail route hides the list and shows a back link, so the list and the detail never squeeze each other on a phone. Invoice forms and line rows use container queries rather than viewport breakpoints because the same component runs full width on a phone and in the narrow detail pane on a desktop.

Screens that stack several independent sections use `Tabs` in `src/components/tabs.tsx`. The open section is stored in the URL hash. Summary figures, page titles, and controls that apply to the whole page stay above the tab bar. Without JavaScript every section stays visible. Long forms pass `inline` to group their fields by topic inside an existing section; that variant keeps the open group in local state so it does not replace the screen's section in the hash, and it does not stick to the top. All groups stay in the form, so one save submits every field.

`/time/playback` replays `src/demo/time-tracking-2026.ts` entry by entry in the browser. It calls the domain time functions and never opens SQLite. The Time screen links to it as a test run.

## Language

The interface is German by default. English is the second language. The cookie `managr-locale` stores `de` or `en`. A missing or unknown value is German. `src/i18n/messages.ts` holds the chrome, and the German catalog is the source of the keys. Domain functions and server actions keep their English sentences, and `tx` translates the known ones when the locale is German. Query keys do not include the locale.

Printed invoices stay German in both languages, including the Kleinunternehmer note. SKR03 account names stay German. Dates and euro amounts stay in `de-DE` format. Stored titles, notes, and checklist rows are not translated when the language changes. The sample company is seeded in German. On startup, known English sample sentences are rewritten only when the company is still marked as the sample and the text still matches.

## Published site

`website/` is the public site. The marketing page is `website/src/pages/index.tsx`. Docusaurus reads `docs/` and does not copy those files. The notes are served at `/docs` (`routeBasePath: "docs"`). `/architecture`, `/domain`, and `/roadmap` redirect there. The German edition is at `/de/docs`, with the translated marketing page at `/de/`; the navbar language menu switches between the two. Translated pages live in `website/i18n/de/docusaurus-plugin-content-docs/current/`, and marketing-page strings in `website/i18n/de/code.json`. `bun run docs` serves the site at `http://localhost:3001/managr/`, and the notes at `http://localhost:3001/managr/docs`. `bun install --cwd website` installs its own dependencies from `website/bun.lock`.

A push to `main` runs `.github/workflows/docs.yml`. That workflow builds `website/` and deploys the static files to GitHub Pages at `https://403access.github.io/managr/`, with the notes at `https://403access.github.io/managr/docs`. The Pages source has to be GitHub Actions. A pull request runs `.github/workflows/docs-test.yml` and does not deploy. GitHub Free does not serve Pages for a private repository. The desk itself is not hosted and has no environment secret.

`docker compose up --build` runs the stack on this computer. The desk container is the Next.js server on port 3000. It reads `src/db/migrations` from the image and keeps `data/` on the host. The site container is nginx on port 3001. The build still uses `baseUrl: /managr/`, and nginx serves that prefix, so the notes stay at `/managr/docs`.

The image copies the source at build time, so a code change needs a rebuild, not a container restart. Dependency installation comes before the source copy, so a normal rebuild keeps that layer unless `package.json` or `bun.lock` changes. `bun run docker:restart` rebuilds and recreates the whole stack, `bun run docker:restart:desk` limits that to the desk, and `bun run docker:restart:site` to the site. `bun run docker:rebuild` bypasses the build cache for the whole stack; `bun run docker:rebuild:desk` and `bun run docker:rebuild:site` do the same for one service. `bun run docker:status`, `bun run docker:logs`, and `bun run docker:down` wrap the matching Compose commands.

The validator container is the KoSIT daemon on port 8080, published only on `127.0.0.1:8090`. The desk reaches it at `http://validator:8080`; a process on the host uses `http://127.0.0.1:8090`. The image pins the engine and the XRechnung rules and verifies both by SHA-256 at build time. See `docs/XRECHNUNG-VALIDATION.md`.

## Checks

`bun install` installs dependencies from `bun.lock`. `bun run test` runs Vitest. `bun run typecheck` runs the TypeScript compiler for the desk and for `website/`. `bun run build` produces the production server. `bun run docs:build` produces the published site, marketing page and docs together.
