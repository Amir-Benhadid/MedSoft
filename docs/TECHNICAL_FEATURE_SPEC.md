# MedSoft technical feature specification

Implementation spec for the ophthalmology product at public baseline `ca724eb` (v1.1.10). It describes the screens, behavior, database changes, oRPC contracts, migrations, and tests for each feature. Proposed names in code formatting are implementation targets. Existing named paths refer to the baseline.

## 1. Build order

| Milestone | Features | Demo that closes the milestone |
| --- | --- | --- |
| M1 — Core visit flow | F01 Shell, F02 Patient workspace, F03 Scheduling and visit board, F04 Encounter lifecycle | Book a patient, check them in on a second workstation, open the exact encounter, save a draft, and sign. A second visit for the same patient that day remains independent. |
| M2 — Ophthalmology charting | F05 Structured eye exams, F06 Dilation, F07 Longitudinal review, F08 Prescriptions and printed documents | Complete and sign a bilateral glaucoma follow-up, compare prior readings, review an attached report, and print a prescription from the finalized visit. |
| M3 — Daily practice completion | F09 Results, referrals and recalls, F10 Checkout, F11 Clinic settings and reporting | Create a referral and recall, prepare a receipt for a split payment, and reconcile the day at a second workstation. |
| M4 — Optional modules | F12 Import and device adapters, F13 Patient self-service, F14 Procedure lists, F15 Glaucoma AI workbench | Each module runs end to end behind its own feature flag and has clinic-defined acceptance fixtures. |

## 2. Implementation conventions

- Keep Electron, React, TanStack Router and Query, Zustand, oRPC, and SQLite. Place screen logic in `src/ui/components`, shared contracts in `src/shared`, oRPC adapters in `src/electron/orpc/routers`, and persistence in `src/electron/db/repositories`. Add domain services when a command spans repositories, such as signing an encounter and updating a visit queue.
- Reuse UUIDs and existing tables where possible. Keep `consultations` as the encounter table and expose its ID as `encounterId` in new contracts. Use explicit `appointmentId` and `encounterId` in both UI routes and writes. Keep patient-context queries scoped by patient and encounter identifiers. Reset the Zustand editor when either changes. Reject a response from a previous context.
- Use runtime-validated inputs and stable error codes such as `VERSION_CONFLICT`, `SLOT_CONFLICT`, `INVALID_TRANSITION`, `IDENTITY_MISMATCH`, and `VALIDATION_FAILED`. Both IPC and LAN should reach the same command implementation. Return the updated record and version from mutations. Send record IDs and versions in realtime events and invalidate the affected queries on receipt.
- For operations whose result may be retried, accept a `requestId` scoped to the operation. Reuse of the request with matching inputs returns the original outcome. Reject reuse with changed inputs. In transactions, look up the request outcome before evaluating a stale version.
- Use additive, numbered SQLite migrations before switching workflows. Seed tests from generated patients and legacy-shaped records. Preserve unknown values when backfilling. Output unmapped row counts for review. Convert and verify reads before switching writes.
- Model clinic-local dates as `YYYY-MM-DD`, fixed instants as UTC with an explicit clinic IANA time zone for display, and floating scheduling templates as local weekday/time plus zone. Use integer minor units and an ISO currency on all new financial records. Keep `OD`, `OS`, and `OU` as canonical eye codes and display `OG` for left eye in French where appropriate.

## 3. Core workflows

### F01 — Role-based navigation and patient context

**Existing entry points** `src/ui/routes/doctor.tsx`, `src/ui/routes/secretary.tsx`, `src/ui/routes/__root.tsx`, and `dashboard/DashboardHeader.tsx`.

- Add a shared shell with Today, Schedule, Patients, Work Queue, and Billing based on staff role. Provide persistent patient search, clinic context, and visible host connection status. Add a patient banner to charts, document previews, merge dialogs, and checkout. Display name, date of birth, chart ID, and encounter date from a single typed context.
- Route chart pages by patient and encounter ID and preserve the previous page when returning from the editor. If a draft has pending edits, provide Save and leave, Leave with unsaved changes, and Stay. Keep focus inside dialogs, restore focus on close, and ensure scheduling and chart actions work with a keyboard.
- Replace the fixed 50/50 clinician layout in `DoctorDashboard.tsx` with a resizable chart area and collapsible history/documents panel. Use a stacked layout on narrow windows. Use semantic status tokens with text across both staff views.
- **Acceptance:** Deep link to an existing visit, then switch patients during a slow query. The previous patient's data never appears in the new chart. Tab order, restore focus, zoom, and keyboard shortcuts work in the packaged app.

### F02 — Patient workspace and duplicate management

**Existing entry points** `PatientSelector.tsx`, `PatientForm.tsx`, `PatientDuplicateMergeDialog.tsx`, `patients.router.ts`, and `patient.repository.ts`.

- Extend existing patient search with exact chart ID and normalized phone first, then accented and unaccented name matching. Display date of birth and chart ID in result rows. Debounce queries, cancel obsolete requests, and use cursor pagination for broad searches.
- Add an Overview, Timeline, Visits, Documents, and Billing workspace. Timeline entries carry type, date, source, encounter link, and eye when applicable. Merge data from existing repositories server-side, order by timestamp plus stable ID, and page by cursor. Add lightweight indexes for patient/date in each timeline source.
- Extend the existing duplicate merge into a preview and commit flow. `patients.previewMerge` returns field conflicts and record counts by type. `patients.commitMerge` takes expected patient revisions and field decisions, validates that both records still match the preview, and moves references transactionally. Add `patient_aliases` so existing links to merged IDs resolve to the survivor. Keep failed merges retryable. Prefer inactive/reactivate actions for routine patient list cleanup.
- **Acceptance:** Search handles accented and similar names. A stale merge is rejected. A completed merge preserves visits, attachments, invoices, tasks, and old chart URLs. Merging twice yields a single survivor.

### F03 — Calendar, check-in, and clinic visit board

**Existing entry points** `secretary/calendar`, `secretary/waitlist`, `appointments.router.ts`, and `waitlist.router.ts`.

- Add day/week/provider views, a list view, and a Today board grouped by arrival, room, dilation, clinician, checkout, and departure. Support drag and drop plus a Move action. Show elapsed time, provider, exam room, and next handoff. Allow rapid keyboard booking and walk-in registration.
- Add `provider_id`, `site_id`, `room_id`, `version`, cancellation reason, and explicit booking timestamps to a scheduling model. Add availability templates and overrides. Model provider and room booking with half-open intervals so adjacent slots can coexist. Validate resource overlap and version in the same write transaction. Return conflicting resources and valid alternatives.
- Separate appointment status (`booked`, `arrived`, `cancelled`, `no_show`, `completed`) from visit board status and invoice status. Persist visit transitions with actor and timestamp. Use `appointments.book`, `reschedule`, `checkIn`, `cancel`, `markNoShow`, and `visits.transition`. Make check-in create or return the same encounter link on retry. Represent a walk-in as a visit without a prior booking. Keep waitlist entries distinct from walk-ins and model slot offers with expiry, status, and appointment link on acceptance.
- **Acceptance:** Two front desks race for the same room. Only a valid booking commits. Staff can rebook a cancellation or accept a waitlist offer, including when a client misses a realtime update. Test midnight, ambiguous and nonexistent DST times, and old `paid` or `creance` attendance rows.

### F04 — Encounter lifecycle, autosave, signing, and addenda

**Existing entry points** `useDoctorDashboardLogic.ts`, `consultationStore.ts`, `FinishConsultationSheet.tsx`, `consultations.router.ts`, and `consultation.repository.ts`.

- Replace implicit same-day encounter selection and completion lookups with exact IDs. Add `consultations.startFromAppointment` and `startWalkIn`; require users creating a second encounter from the same appointment to choose the clinically approved repeat-visit path. Backfill appointment links only for unambiguous historical matches.
- Add `revision` and workflow status to encounters. Reuse the existing snapshot structure where compatible for `encounter_versions`, and add `encounter_addenda`. Preserve old completed records as historical records with original provenance. Create a signed snapshot only through an explicit Sign action that captures author, visit, server timestamp, and persisted contents.
- Implement `consultations.saveDraft({ encounterId, expectedRevision, changes, requestId })`, `sign({ encounterId, expectedRevision, requestId })`, `addAddendum`, and `voidDraft`. Save section deltas after a short debounce, keep unacknowledged changes visible, and preserve them on conflict. Offer a conflict view listing changed sections with Reload or Copy changes for reconciliation. Disable duplicate actions while pending and distinguish paper downtime, queued local work if supported, and committed saves.
- Replace the combined finish dialog with a sign/review sheet followed by a checkout handoff. Signing transaction records the version and marks the linked clinic visit ready for the appropriate handoff. It can create a single checkout work item if needed. Billing opens and issues an invoice independently.
- **Acceptance:** One patient has two encounters on the same date. Signing one changes only that visit. Two clients editing the same encounter cannot silently overwrite each other. Retry after a lost response creates one signed version and one checkout work item. A signed visit is read-only and allows a separate addendum.

## 4. Ophthalmology features

### F05 — Structured bilateral examination

**Existing entry points** `RefractionTab.tsx`, `EyeRefractionPanel.tsx`, `TonometryTab.tsx`, `ClinicalExamTab.tsx`, existing `eye_measurements` persistence, and `consultation.schema.ts`.

- Build an `EyeMeasurementGrid` with frozen OD/left headers, explicit unit and method per measurement, logical keyboard order, independent value states, and visually grouped primary exam fields. Keep rapid keyboard entry for sphere/cylinder/axis, acuity and IOP. Accept localized decimal input and preserve original precision on round-trip.
- Extend the existing measurements model with codes, eye, method, unit, `observedAt`, `source`, raw imported value, and value status (`measured`, `unknown`, `unable`, `declined`). Use structured acuity notation and correction flags. Validate code-specific structure and display both original notation and any approved normalized value. Keep device-entered and manual entries identifiable.
- Add clinician-configurable versioned exam templates and per-section notes. Attach a template version to the encounter. Copy-forward opens a field-level comparison, records source encounter and values, and leaves unchecked fields untouched. Default to manual review for laterality-critical fields.
- **Acceptance:** Right and left values remain correct after tab switching, saving, reopening, comparing history, and PDF rendering. Empty and zero values remain distinct. A correction to one eye keeps the other intact. Historical asymmetric measurements migrate without inferred side changes.

### F06 — Dilation orders, administration, and readiness

**Existing entry points** `DoctorDilationDialog.tsx`, `DilationSection.tsx`, `CompactDilationControl.tsx`, and the `dilations` table.

- Persist orders separately from administrations. Convert the current appointment/waitlist links to the associated visit where known and retain source references. Each order records selected eye(s), requested agent, actor, and time. Each administration captures actual agent, eye, performer, and server-confirmed time. Keep cancellation reasons and partial administrations.
- Commands `dilations.order`, `recordAdministration`, `cancelOrder`, and `confirmReady` update the board and chart timeline. Calculate elapsed display from recorded timestamps. Allow clinic-configured readiness cues and a deliberate Ready action. Show timer, missing eye, retries, late entry, and blocked states with a text label.
- **Acceptance:** A bilateral order with one eye administered remains partial. Two workstations observe the same recorded events. Retrying administration avoids duplicates, changing source visit preserves historical events, and legacy records retain only the detail actually recorded.

### F07 — Glaucoma follow-up and imaging review

**Existing entry points** `HistorySheet.tsx`, existing doctor patient views, and clinical data fields in the consultation schema.

- Add a glaucoma view with date-range filters, OD and left series, comparable IOP points with method, intervention markers, and an accessible result table. Selecting a point opens the source encounter. Provide side-by-side previous/current observations, with independently selectable examination dates and a clear original-result link.
- Add an Imaging & Tests panel for OCT, fundus photos, visual field reports, pachymetry, and other clinic tests. `attachments` holds patient/encounter IDs, study type, side, acquisition date, provenance, checksum, file type, and storage reference. Upload to a temporary staging area, validate type and size, confirm patient and eye, and finalize original plus preview reference. Reconcile staged orphans after failed writes. Start with PDF and photo attachments.
- Allow follow-up date or interval from signed plan, linked to F09 recall. Show pending results and task owner beside trends. Define warning states for missing laterality, metrics using incompatible methods, duplicates, and unavailable originals. Keep graph interpolation and any unit conversion explicit.
- **Acceptance:** Import a prior right-eye OCT report and a current left-eye report. Comparison preserves source dates and laterality. A failed upload can be retried without duplicate files. The clinician can trace each trend point and recall to the original encounter.

### F08 — Medication, prescriptions, letters, and printing

**Existing entry points** `PrescriptionTab.tsx`, `DocumentsContainer.tsx`, `useDocumentSync`, `usePrintHandlers.ts`, the medication repository, and the current document generation modules.

- Extend medication entry with explicit product and optional free text, strength/unit, route, eye when relevant, frequency, duration, quantity, and instructions. Add active/stopped history and structured allergy entry. Keep eyeglass and contact lens prescriptions as separate template types with values pulled from the current encounter through an explicit preview.
- Add `document_templates`, `document_versions`, and `document_delivery_attempts`. Version fields and localized templates. One renderer consumes the resolved patient, encounter, clinic, and template versions for both preview and issuance. `documents.issue` freezes the input and rendered file. `print` queues an issued version and records the result. `replace` creates a new version linked to the previous one.
- Build a two-pane editor with preview, page size, explicit destination, reprint, and error/retry. Include glasses, contact lens, medication, referral, visit summary, certificates, and reports. Support A4/Letter and French/English formatting without hard-coded footer or clinic data. Preserve existing dynamic template capabilities.
- **Acceptance:** Synthetic English and French PDFs match approved fixtures, include the correct patient, visit, and eye, and show no clipping on both page sizes. Printer failure can be retried. Reprinting an issued letter returns its original content after a template edit.

## 5. Clinic operations

### F09 — Results inbox, referrals, tasks, and recalls

**Existing entry points** `todos.router.ts`, `todo.repository.ts`, doctor and secretary messaging, and the encounter follow-up fields.

- Keep general todos and add linked `work_items` with patient, encounter, type, owner, due date, state, priority, and source reference. Add `work_item_events`. Add a paginated inbox by owner/team, due/overdue, unassigned, and subject. Highlight source result plus last update. Provide acknowledge, assign, defer, reopen, complete, and escalate actions.
- Create referrals from issued letters with recipient, sent state, delivery or acknowledgement history, and received response. Keep results pending until a named reviewer acknowledges them and optionally creates a follow-up. Model recalls with recommended date, attempt log, booking outcome, and closure reason. Allow snooze dates without replacing the original due date.
- **Acceptance:** A result returns while its assigned doctor is away. Covering staff can reassign and act. Delivery failure or overdue recall remains visible until explicitly resolved. Duplicate integration callbacks do not create duplicate work items.

### F10 — Private-pay billing and checkout

**Existing entry points** `invoices.router.ts`, `invoice.repository.ts`, `useFinishSheetLogic.ts`, secretary `PaymentDetailsSection.tsx`, and shared billing components.

- Add invoice line items, versioned service prices, payment allocations, adjustments/reversals, receipts, and settlement records. Compute paid and outstanding amounts from ledger entries and return derived states. Keep recorded historical currency and distinguish migrated paid totals from independently documented payment methods.
- `billing.issueInvoice`, `recordPayment`, `reversePayment`, `refund`, `issueReceipt`, and `reconcileDay` accept explicit invoice and amount/currency. Make duplicate payment and receipt retries safe. Verify refunds against available settled amounts. Use numbered receipts and record reason and method for adjustments. Allow split payments and balance carryover at checkout.
- Build a checkout queue and ledger view with charges, receipts, balance, reversals, and payment method summary. Add CSV export on authorized filters including provider, site, date, and currency. Add a later billing-provider adapter behind a feature flag when required.
- **Acceptance:** Partial cash and card, original invoice, refund, closing totals, and receipt exports reconcile to the cent. A retry cannot double-charge or duplicate a receipt. Checkout works on a signed encounter without mutating the clinical record.

### F11 — Clinic setup, localization, and operating reports

**Existing entry points** `SetupWizard.tsx`, doctor `SettingsContainer.tsx`, `ConsultationTypesParams.tsx`, `TodayResume.tsx`, and `MonthlyResume.tsx`.

- Add typed clinic settings for identity, time zone, language, currency, sites, providers, room resources, appointment types, office hours, printer defaults, and template versions. Expose workstations and printer test on a setup checklist. Validate inputs inline and save per step. Map legacy French/DZD defaults on upgrade and let new installs choose independently.
- Consolidate strings and date/money formatting into shared utilities and locale dictionaries. Add separate document language per output. Normalize numeric entry without converting stored amounts or repeatedly rounding.
- Define report metrics as versioned queries with named denominator and date basis. Add schedule utilization, no-shows, wait time checkpoints, outstanding follow-up, daily collections, and receivables. Show filter scope, date, and currency. Provide a drill-down where appropriate.
- **Acceptance:** Configure a French/DZD site and an English/CAD test clinic independently. Audit totals against their own synthetic source rows. Switching display language preserves document language, currency, and stored timestamps.

## 6. Optional modules

| ID | Implementation slice | Acceptance |
| --- | --- | --- |
| F12 — Historical imports and device adapters | Add an import queue, mapping preview, error CSV, checksum-based deduplication, resumable jobs, and source crosswalk per clinic. Run one explicit adapter for vendor CSV/PDF, image, or supported ophthalmic study exports. Carry original identifiers and eye labels. Stage ambiguous matches for manual assignment. | The same fixture can be imported twice without duplicate visits or studies. A file with mismatched identifiers waits for confirmation. Logs show row counts and statuses. |
| F13 — Patient self-service | Add appointment request links, digital intake forms, and reminder delivery with a small staff review queue. Model request, accepted/declined, expired, and completed states. Map proposed demographic changes into a diff for staff review before updating the main record. | Expired and reused links behave predictably. A request cannot double-book a slot. Staff sees delivery failures, and patients receive confirmations only after actual booking. |
| F14 — Procedure lists | Add templates for clinic procedures such as cataract follow-up or injection days, resource-aware booking, side/eye confirmation, procedure notes linked to visits, and follow-up bundles. Let the clinic configure applicable fields and inventory integration. | Provider and room conflicts are validated. A side discrepancy blocks final recording until reconciled. Booking a procedure and issuing a note occur once on retry. |
| F15 — Glaucoma AI workbench | Add a separate feature-flagged research screen accepting an approved study reference. Define a versioned result contract with job, study, eye, model version, supported-input status, quality/abstention, and reviewer disposition. Keep inference jobs out of the chart/save transaction. Prototype the UI using synthetic outputs. | Job replay and wrong-eye mismatches are handled. Unsupported input and abstention have distinct states. Outputs remain visibly labeled and separate from signed records; a clinician can review a result without the application updating the plan. |

## 7. Integration test matrix

| Scenario | Coverage |
| --- | --- |
| Existing database upgrade | Historical encounter states, appointments without encounter links, free and partially paid invoices, per-eye observations, and legacy documents remain readable. Ambiguous records stay unresolved and can be corrected from the relevant screen. |
| Day in clinic | Playwright covers find/create patient → book → arrive → room → dilation → chart → sign → print → receive payment → create recall. Run the same journey against a packaged desktop host and a second workstation where actions cross the LAN. |
| Concurrency and retry | Appointment overlap, two edits to the same encounter, check-in retries, sign retries, payment retries, duplicate imports, and reconnect invalidation. Assert both visible states and persisted rows. |
| Identity and laterality | Similar names, wrong chart/encounter combination, second same-day visit, OD/left switching, partial dilation, attachment mismatch, and issued document preview. Verify that source context remains legible. |
| Locale, time, and money | Accented search, locale decimal entry, UTC and clinic dates, DST boundaries, A4/Letter, French/English PDF fixtures, integer totals, and independent CAD/DZD histories. |

First implementation PR: add an explicit appointment-to-encounter link and an oRPC command that creates or reopens that exact encounter from the calendar context. Test two visits for the same patient on one day and a repeated command after an interrupted response. Use that link as the foundation for later workflow changes.
