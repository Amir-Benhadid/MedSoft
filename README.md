# MedSoft

**MedSoft** is a modern, comprehensive desktop application designed for medical appointments and practice management. Built with robust web technologies and wrapped in Electron, it offers a seamless experience for doctors and secretaries to manage patient data, consultations, prescriptions, and billing.

## Download

You can download the latest version of MedSoft from the [Releases Page](https://github.com/Amir-Benhadid/MedSoft/releases/latest).

## Features

*   **Patient Management**: Complete patient records, history, and contact details.
*   **Appointment Scheduling**: Interactive calendar for managing appointments and walk-ins.
*   **Doctor Dashboard**:
    *   **Consultations**: Dedicated interface for conducting consultations.
    *   **Clinical Exams**: Record visual acuity, refraction, tonometry, and slit lamp exams.
    *   **Prescriptions**: Generate and print prescriptions effortlessly.
    *   **Medical History**: Track patient history and previous treatments.
*   **Document Management**: Generate and manage medical certificates, reports, and referrals.
*   **Billing & Invoicing**: Track payments, generate invoices, and manage practice finances.
*   **Hybrid Data**: Uses local **SQLite** for speed and offline capability, with **Supabase** sync for backup and multi-device support.
*   **Auto-Updates**: Seamless background updates to keep the software current.

## Local diagnostic logs

MedSoft writes structured diagnostic logs on **each computer**, under its Electron user-data folder in `logs/diagnostics.jsonl`. Press **Ctrl+Shift+L** in either MedSoft window to open that folder. Typical locations are `%APPDATA%/medsoft/logs` on Windows, `~/.config/medsoft/logs` on Linux, and `~/Library/Application Support/medsoft/logs` on macOS; the shortcut uses the actual configured location.

The current file and four rotated copies (`diagnostics.jsonl.1` through `.4`) are limited to 2 MiB each (10 MiB total). Oldest records are discarded. Files are private to the OS user on POSIX systems; Windows uses the user-data directory's inherited access controls. A disk/permission failure disables file logging for that session and leaves console logging active.

Events include application/window/server lifecycle, renderer crashes or hangs, and RPC start/completion/failure with timestamp, version, per-launch session ID, request ID, transport, duration, selected numeric consultation-type IDs and workflow states where applicable. Remote secretary actions execute and are logged on the host; the secretary machine has its own local application logs. These are operational diagnostics, **not a complete medical audit trail** or a recording of every click. Existing raw `console.*` output is not copied to these files.

Do not pass patient names/IDs, clinical notes, PINs, credentials, request bodies, responses or raw exceptions to diagnostic events. The file writer only accepts allowlisted metadata; event names must be static strings. No new reports are uploaded without consent. You can also privately share local diagnostic files after reviewing them; do not include the patient database.

**Private remote delivery:** **Aide → Envoyer un diagnostic…** or **Ctrl+Shift+D** asks for consent to send up to 1,000 recent technical events to your configured HTTPS receiver. Failed uploads have a bounded seven-day retry queue; no ongoing telemetry is enabled. The receiver supports authenticated retrieval, retention and optional email notifications containing only a report reference. Hosting/configuration is required: see **[support/README.md](support/README.md)** for deployment, credentials and exactly what the maintainer must provide. Never embed email passwords or administrator keys in the desktop application.

## Technology Stack

*   **Core**: [Electron](https://www.electronjs.org/), [React](https://react.dev/), [TypeScript](https://www.typescriptlang.org/)
*   **Build Tool**: [Vite](https://vitejs.dev/)
*   **Styling**: [TailwindCSS](https://tailwindcss.com/)
*   **Database**: [better-sqlite3](https://github.com/WiseLibs/better-sqlite3) (Local), [Supabase](https://supabase.com/) (Cloud Sync)
*   **Architecture**: Multi-window architecture with robust IPC communication.

## Getting Started

### Prerequisites

*   **Node.js**: v18 or higher (v20+ recommended)
*   **pnpm**: v9+ (Recommended package manager)

### Installation

1.  **Clone the repository**
    ```bash
    git clone https://github.com/Amir-Benhadid/MedSoft.git
    cd MedSoft
    ```

2.  **Install dependencies**
    ```bash
    pnpm install
    ```

3.  **Setup Environment**
    Create a `.env` file in the root directory (see `.env.example` if available) with necessary API keys (e.g., Supabase credentials).

### Running Locally

Start the development server with hot-reloading:

```bash
pnpm run dev
```

This will launch:
*   Vite server for the UI (`localhost:3000`)
*   Electron main process

## LAN consultation and billing workflow

### Doctor workflow updates

The doctor's patient list displays the recorded **arrival/presence time**, not the scheduled appointment time. An appointment without a recorded arrival displays `—`. Waiting patients are ordered by arrival time when available.

Clinical edits automatically save after a **one-second pause**, with a **five-second maximum wait during continuous typing** (excluding time spent waiting for an in-flight save). Autosave includes eye measurements, clinical examination, prescriptions and document changes. It never finishes the consultation or changes payment/scheduling status. The header shows pending/saving/saved/error feedback. Failed saves retain the unsaved flag; a new edit or the **Sauvegarder** button retries without an automatic retry loop. Navigation prompts remain for unsaved changes. Do not force-close the app while a save is pending; no extra patient-data copy is placed in browser storage.

Optical **brands, materials and glasses types/treatments** support multiple choices, including Anti-UV. Alternatives are stored and displayed in documents with **` ou `**, preserving the existing string-based database format. Existing/custom choices are retained and additional custom choices can be entered in the selector. Spherical/toric contact-lens geometry remains single-choice because it controls conversion calculations. Existing document-specific overrides are preserved on consultation loading.

### Shared visit workflow

Keep the shared database on the doctor host (`appMode: both`) and configure secretary machines as network clients. The doctor confirms the consultation and its fees; the secretary collects payment against its linked appointment or waitlist entry. LAN checkout does not create or complete clinical consultations.

Receipts use incremental amounts and unique request IDs. After a network error, use **Vérifier le paiement** to retry the same receipt, including after closing and reopening the sheet in the same application session. Do not record the same cash as a second receipt while its first request is uncertain. Retry protection requires session storage; do not clear it or restart the application before resolving an uncertain payment.

**Upgrade:** back up the host database, close all clients, upgrade the host and every client together, then reopen them. An additive migration adds visit links and payment receipts while retaining existing invoices and paid balances. Older clients that overwrite cumulative paid totals are deliberately rejected. Do not mix client versions or roll back to old clients for taking payments.

Legacy consultations are linked automatically only when their scheduling source is unambiguous. Multiple same-day visits without a stored link require record review rather than guessing. These checks enforce workflow consistency; they do not add authentication or role-based API security.

Focused regression tests (Node 22.13+ for the test-only SQLite adapter):

```bash
pnpm exec vitest run src/tests/unit/electron/visit-billing.test.ts src/tests/unit/hooks/orpc-http-client.test.ts src/tests/unit/hooks/useSecretaryPaymentLogic.test.tsx src/tests/unit/hooks/useDoctorDashboardLogic.test.tsx src/tests/unit/hooks/useFinishSheetLogic.test.tsx src/tests/unit/components/ConsultationSection.test.tsx
```

Before deployment, also verify on two connected machines: doctor confirmation appears on the secretary screen; partial and final payments update both screens; a dropped response can be retried without creating a second receipt; and editing an old completed consultation does not change today's queue. Automated HTTP tests exercise the host handlers but do not replace a real-device LAN check.

## Building and Release

To build the application for production (Windows):

```bash
pnpm run build:win
```

To publish a new release (requires GitHub Token):

```bash
pnpm run dist
```

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## License

© [Amir Benhadid](https://github.com/Amir-Benhadid)
