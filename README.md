# AutoPilot — AI Procurement Exception Command Center

AutoPilot turns supply-chain disruption signals into decision-ready incident
cases. Operators can monitor exposure, understand deadline and inventory impact,
review AI recommendations, ask grounded questions in natural language, and start
Supervity orchestration without leaving the command center.

The product combines a FastAPI operational backend, a Next.js command-center UI,
DeepSeek tool calling, Supabase/PostgreSQL records, and Supervity workflows with
human review and auditability built into the operating flow.

## How it works

```mermaid
flowchart LR
    A[Disruption and inventory data] --> B[FastAPI command center]
    B --> C[Dashboard and Workbench]
    D[Operator question] --> E[DeepSeek AI Manager]
    E --> F[Whitelisted read-only tools]
    F --> B
    E --> G[Supervity orchestration]
    G --> H[Human review and audit trail]
```

The AI Manager never receives arbitrary SQL access. It can only use bounded,
server-defined tools for incidents, inventory, insights, suppliers, KPIs,
Workbench cases, and workflow operations.

---

## Prerequisites

Before you begin, make sure you have these installed on your machine:

| Tool               | macOS                                                               | Windows                                                                  | Why you need it                                               |
| ------------------ | ------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------- |
| **Docker Desktop** | [Download for Mac](https://www.docker.com/products/docker-desktop/) | [Download for Windows](https://www.docker.com/products/docker-desktop/)  | Runs all services (backend, frontend, database) in containers |
| **Git**            | Pre-installed or `brew install git`                                 | [Download](https://git-scm.com/download/win) or `winget install Git.Git` | Clone the repository                                          |

> **Windows users:** Make sure WSL 2 is enabled (Docker Desktop will prompt you). If you see a WSL error, run `wsl --install` in PowerShell as Administrator and restart.

---

## 🚀 Getting Started — Step by Step

### Step 1: Clone the Repository

**macOS (Terminal) / Windows (PowerShell / Git Bash):**

```bash
git clone https://github.com/Bonk1211/AutoPilot-Bonk.git
cd AutoPilot-Bonk
```

### Step 2: Create Your Environment File

**macOS / Linux:**

```bash
cp .env.example .env
```

**Windows (PowerShell):**

```powershell
Copy-Item .env.example .env
```

**Windows (Command Prompt):**

```cmd
copy .env.example .env
```

> `AUTH_BYPASS=true` starts the app with a development user. The UI can run with
> sample fallback data, but the live AI Manager requires `DEEPSEEK_API_KEY`, and
> orchestration requires the `AUTO_*` Supervity settings described below.

### Step 3: Start Docker Desktop

1. Open **Docker Desktop** from your Applications (Mac) or Start Menu (Windows)
2. Wait until the Docker icon in your system tray/menu bar shows **"Docker Desktop is running"**
3. If this is your first time, Docker may take 1-2 minutes to initialize

### Step 4: Start All Services

**macOS / Linux (Terminal):**

```bash
make up
```

**Windows (PowerShell):**

```powershell
.\scripts\start.ps1
```

> This script clears WSL2 port conflicts, starts Docker, and verifies all services are reachable.
> You can still use `docker compose up --build -d` directly, but the script handles a common Windows networking issue automatically.

> First run takes 2-5 minutes to download images and build containers. Subsequent runs use cache and start in ~15 seconds.

### Step 5: Verify Everything is Running

**macOS / Linux:**

```bash
docker compose ps
```

**Windows (PowerShell):**

```powershell
docker compose ps
```

You should see 3 services with status `running` or `Up`:

```
NAME                         STATUS
autopilot-bonk-postgres-1    running (healthy)
autopilot-bonk-backend-1     running
autopilot-bonk-frontend-1    running
```

### Step 6: Open Your Command Center

| Service          | URL                                                              | What it is                                      |
| ---------------- | ---------------------------------------------------------------- | ----------------------------------------------- |
| 🖥️ **Dashboard** | [http://localhost:3001](http://localhost:3001)                   | Your Command Center UI                          |
| ⚙️ **API Docs**  | [http://localhost:8001/api/docs](http://localhost:8001/api/docs) | Backend Swagger documentation                   |
| 🗄️ **Database**  | `localhost:5432`                                                 | PostgreSQL (user: `user`, password: `password`) |

**You should see the Command Center dashboard with:**

- Live incident, exposure, inventory, and recovery KPIs
- Prioritized procurement exceptions and recovery options
- An incident deadline path showing what is done, next, overdue, and when impact begins
- Customer and inventory protection views
- AI Manager, AI Insights, Policies, Workbench, and audit interfaces

---

## 🛑 Stopping & Restarting

### Stop All Services

**macOS / Linux:**

```bash
make down
```

**Windows (PowerShell):**

```powershell
docker compose down
```

### Restart (without rebuilding)

**macOS / Linux:**

```bash
docker compose up -d
```

**Windows (PowerShell):**

```powershell
docker compose up -d
```

### Full Rebuild (after code changes)

**macOS / Linux:**

```bash
make up
```

**Windows (PowerShell):**

```powershell
docker compose up --build -d
```

### Clean Reset (fresh start — removes all data)

**macOS / Linux:**

```bash
docker compose down -v
make up
```

**Windows (PowerShell):**

```powershell
docker compose down -v
docker compose up --build -d
```

---

## 📋 Common Commands Reference

### macOS / Linux (using `make`)

| Command                                     | What it does                           |
| ------------------------------------------- | -------------------------------------- |
| `make up`                                   | Build and start all services           |
| `make down`                                 | Stop all services                      |
| `make logs-be`                              | Stream backend logs (live)             |
| `make logs-fe`                              | Stream frontend logs (live)            |
| `make reset-db`                             | Reset database and re-seed sample data |
| `make migrate-create MSG='add users table'` | Create a new database migration        |
| `make migrate-up`                           | Apply all pending migrations           |
| `make migrate-down`                         | Rollback the last migration            |
| `make migrate-history`                      | Show migration history                 |
| `make lint`                                 | Lint backend + frontend code           |
| `make test-be`                              | Run backend unit tests                 |
| `make help`                                 | Show all available commands            |

### Windows (using `docker compose` directly)

| Command                                                                        | What it does                 |
| ------------------------------------------------------------------------------ | ---------------------------- |
| `docker compose up --build -d`                                                 | Build and start all services |
| `docker compose down`                                                          | Stop all services            |
| `docker compose logs -f backend`                                               | Stream backend logs (live)   |
| `docker compose logs -f frontend`                                              | Stream frontend logs (live)  |
| `docker compose exec backend python scripts/reset_db.py`                       | Reset database               |
| `docker compose exec backend alembic revision --autogenerate -m "description"` | Create migration             |
| `docker compose exec backend alembic upgrade head`                             | Apply all pending migrations |
| `docker compose exec backend alembic downgrade -1`                             | Rollback last migration      |
| `docker compose exec backend alembic history --verbose`                        | Show migration history       |
| `docker compose exec backend pytest`                                           | Run backend tests            |

> **Tip for Windows:** You can install `make` via [Chocolatey](https://chocolatey.org/) (`choco install make`) or [Scoop](https://scoop.sh/) (`scoop install make`) to use the shorter `make` commands.

---

## 🔍 Viewing Logs & Debugging

### Watch all logs at once

```bash
# macOS / Linux
docker compose logs -f

# Stop following with Ctrl+C
```

### Watch a specific service

```bash
# Backend only
docker compose logs -f backend

# Frontend only
docker compose logs -f frontend

# Database only
docker compose logs -f postgres
```

### Check if a service is healthy

```bash
# Quick health check
curl http://localhost:8001/api/health

# Or check container status
docker compose ps
```

### Restart a single service (without touching others)

```bash
docker compose restart frontend
docker compose restart backend
```

---

## What's Included

### Backend (FastAPI + Python)

- ✅ FastAPI with auto-generated Swagger docs
- ✅ PostgreSQL/Supabase operational data access with Alembic migrations
- ✅ Auth system with dev-mode bypass (`AUTH_BYPASS=true`)
- ✅ Audit logging middleware (every request logged)
- ✅ Role-based authorization engine
- ✅ DeepSeek chat-completions client with a bounded tool-calling loop
- ✅ Read-only tools for incidents, insights, inventory, suppliers, Workbench, and KPIs
- ✅ Audited Supervity workflow trigger and workflow-run status tools
- ✅ Owner-scoped conversation history and authenticated SSE responses

### Frontend (Next.js + React)

- ✅ Premium glassmorphic UI with Framer Motion animations
- ✅ Operational dashboard with prioritized incident and exposure metrics
- ✅ Incident deadline path with countdowns and business-impact explanations
- ✅ AI Policies page with demo data (5 sample policies)
- ✅ AI Insights page backed by open Workbench cases and Supervity LLM runs
- ✅ Threaded AI Manager with GitHub-flavored Markdown and live tool progress
- ✅ Reader-friendly chat scrolling that pauses when the operator scrolls upward
- ✅ Workbench with local and Supervity human-review cases
- ✅ Settings page
- ✅ Command palette (⌘K / Ctrl+K)

### Infrastructure

- ✅ Docker Compose for one-command startup
- ✅ Pre-built production frontend (instant page loads)
- ✅ Cross-platform (macOS, Windows, Linux)

## AI Manager and orchestration architecture

The full-page AI Manager sends each saved user message to
`POST /api/chat/threads/{thread_id}/respond/stream`. DeepSeek decides whether to
answer directly, query incidents, inventory, insights, suppliers, Workbench, or
KPIs through bounded read-only tools, or start/check a Supervity workflow. Tool
progress updates the existing live assistant message through SSE, and only the
final natural-language response is stored in `chat_messages`.

Available AI Manager tools:

| Tool                         | Purpose                                              |
| ---------------------------- | ---------------------------------------------------- |
| `query_incidents`            | Read recent incidents, optionally filtered by status |
| `query_insights`             | Read active incident insights                        |
| `query_inventory_position`   | Read item and location inventory positions           |
| `query_workbench_queue`      | Read unresolved local review cases                   |
| `query_supplier_tiers`       | Trace parent and dependent supplier relationships    |
| `query_command_center_kpis`  | Calculate current operational KPIs                   |
| `trigger_supervity_workflow` | Start the configured workflow and audit it           |
| `get_workflow_run_status`    | Fetch one known workflow run and its activities      |

The loop is capped at five model/tool iterations. Malformed model arguments and
tool failures are returned to the model as structured tool errors rather than
breaking the browser stream.

Configure `DEEPSEEK_API_KEY` to enable this flow. `DEEPSEEK_API_URL` defaults to
`https://api.deepseek.com`, `DEEPSEEK_MODEL` defaults to `deepseek-v4-flash`,
and `DEEPSEEK_API_TIMEOUT_SECONDS` defaults to 60 seconds. The separate floating
Ask AI widget continues to use the Supervity agent routes; configure
`AUTO_STREAM_TIMEOUT_SECONDS` when those workflow streams need longer than the
default 900 seconds.

The Workbench merges local `escalation_queue` rows with pending Supervity
`/api/v1/user-forms` reviews. Remote items use the native Supervity form in a
sandboxed iframe, and their audit trail is loaded from the associated
`workflowRunId`. Set `AUTO_WORKBENCH_SUPERVITY_ENABLED=false` only if you want a
local-only queue.

Local cases are matched to Supervity workflow-run details using either
`workflow_run_id` in the escalation package or `incident_id` in the run
inputs/step outputs. Keep one of those identifiers in your Auto workflow output
so the trace is reliably replayable.

AI Insights are generated asynchronously by the orchestrator and stored in the
Supabase `ai_insights` table. The web API only reads active stored rows; opening
or refreshing the page never invokes an LLM. Create the table with:

```bash
alembic upgrade head
```

Configure the orchestrator to upsert one row per insight. The `review_steps`
column is an ordered JSONB array that tells the reviewer exactly what to do:

```json
{
  "id": "queue-risk-INC-123",
  "incident_id": "INC-123",
  "review_form_id": "supervity-form-uuid",
  "workflow_run_id": "supervity-run-uuid",
  "category": "queue_risk",
  "title": "Review supplier exposure",
  "description": "The case requires a human sourcing decision.",
  "severity": "high",
  "confidence": 0.9,
  "suggested_action": "Open the Workbench case",
  "action_type": "workbench_review",
  "status": "active",
  "source": "supervity_orchestrator",
  "review_steps": [
    {
      "order": 1,
      "title": "Verify the disruption",
      "instruction": "Compare the notice with the supplier and logistics evidence.",
      "reason": "Avoid acting on an uncorroborated notice.",
      "expected_outcome": "The disruption is confirmed or dismissed."
    },
    {
      "order": 2,
      "title": "Choose a recovery path",
      "instruction": "Compare cost, lead time, and contractual exposure.",
      "expected_outcome": "A defensible option is selected."
    }
  ],
  "evidence": {
    "case_ids": ["INC-123"],
    "facts": ["Evidence copied from the case package"]
  }
}
```

Set old rows to `resolved`, `dismissed`, or `archived` to hide them from the
active Insights view without deleting their audit history.

---

## Implemented product workflows

| Workflow                           | Implementation                                                                                        |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------- |
| **Monitor disruption exposure**    | Dashboard combines incidents, inventory, customer impact, recovery cost, and severity KPIs            |
| **Understand the response window** | Incident deadline path identifies the next action, countdown, stock breach, and customer-impact point |
| **Ask operational questions**      | DeepSeek selects grounded read-only tools and synthesizes a Markdown response from their results      |
| **Start orchestration**            | AI Manager can trigger the configured Supervity workflow and record an audit event                    |
| **Review exceptions**              | Workbench merges local escalation rows with pending Supervity user forms                              |
| **Trace decisions**                | Workflow activities, form IDs, case IDs, and audit records remain correlated                          |
| **Read AI insights**               | Active orchestrator-generated guidance is read from `ai_insights` without generation on page load     |

The separate floating **Ask AI** widget intentionally continues to use the
legacy `/api/agent/trigger` flow. The full-page `/ai/manager` experience is the
DeepSeek-powered, tool-calling interface.

See **[`docs/command-center-guide.md`](docs/command-center-guide.md)** for the full architecture guide.

---

## Project Structure

```
AutoPilot-Bonk/
├── app/                    # Backend (FastAPI)
│   ├── main.py             # App entry point
│   ├── security.py         # Auth + AUTH_BYPASS logic
│   ├── authz.py            # Authorization engine
│   ├── models/             # SQLAlchemy models
│   ├── schemas/            # Pydantic schemas
│   ├── routers/            # API endpoints
│   ├── services/           # Business logic
│   └── core/               # Database, storage
├── frontend/               # Frontend (Next.js)
│   ├── src/app/            # Pages (dashboard, AI, admin, etc.)
│   ├── src/components/     # Reusable UI components
│   └── src/lib/            # API client, utilities
├── alembic/                # Database migrations
├── scripts/                # Seed data, utilities
├── docs/                   # Documentation
│   ├── command-center-guide.md   # ⭐ What to build
│   ├── hackathon-brief.md        # ⭐ Problem statements
│   ├── design-system-template.md # UI patterns
│   └── Audit System Guide.md     # Audit logging
├── docker-compose.yml      # Service orchestration
├── Dockerfile              # Backend container
├── Makefile                # Dev commands (macOS/Linux)
└── .env.example            # Environment config template
```

---

## Key Environment Variables

| Variable                           | Default                     | Description                                      |
| ---------------------------------- | --------------------------- | ------------------------------------------------ |
| `AUTH_BYPASS`                      | `true`                      | Skip all auth (dev mode)                         |
| `APP_ENV`                          | `development`               | Backend mode                                     |
| `DATABASE_URL`                     | auto-generated              | PostgreSQL connection                            |
| `FRONTEND_URL`                     | `http://localhost:3001`     | CORS origin                                      |
| `DEEPSEEK_API_KEY`                 | required for AI Manager     | DeepSeek server-side API key                     |
| `DEEPSEEK_API_URL`                 | `https://api.deepseek.com`  | DeepSeek API base URL                            |
| `DEEPSEEK_MODEL`                   | `deepseek-v4-flash`         | Tool-capable chat model                          |
| `DEEPSEEK_API_TIMEOUT_SECONDS`     | `60`                        | Timeout for each model call                      |
| `AUTO_API_KEY`                     | required for orchestration  | Supervity server-side API key                    |
| `AUTO_WORKFLOW_ID`                 | required for orchestration  | Workflow triggered by the AI Manager             |
| `AUTO_ACTIVE_ORG`                  | none                        | Active Supervity organization                    |
| `AUTO_API_URL`                     | `https://auto.supervity.ai` | Supervity API base URL                           |
| `AUTO_API_TIMEOUT_SECONDS`         | `120`                       | Timeout for Supervity API calls                  |
| `AUTO_STREAM_TIMEOUT_SECONDS`      | `900`                       | Maximum floating-widget workflow stream lifetime |
| `AUTO_WORKBENCH_SUPERVITY_ENABLED` | `true`                      | Include pending Supervity forms in Workbench     |

---

## Validation

Run the focused backend integration tests:

```bash
python -m pytest tests/test_deepseek_service.py tests/test_supervity_integration.py -v
```

Run the complete backend suite:

```bash
python -m pytest tests/ -v
```

Validate and build the frontend:

```bash
cd frontend
npx tsc --noEmit
npm run build
```

The schema compatibility tests inspect the configured `DATABASE_URL`; use a
database containing the operational pipeline tables when running the full suite.

---

## 🛠️ Troubleshooting

| Problem                                         | Solution                                                                                                                                                                           |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Docker not found**                            | Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) and make sure it's running                                                                               |
| **Port 3001 already in use**                    | Stop whatever is on that port: `lsof -ti:3001 \| xargs kill` (Mac) or change the port in `docker-compose.yml`                                                                      |
| **Port 5432 already in use**                    | You have a local PostgreSQL running. Stop it or change the port in `docker-compose.yml`                                                                                            |
| **`make` not found (Windows)**                  | Use `docker compose` commands directly (see table above) or install make via `choco install make`                                                                                  |
| **WSL error (Windows)**                         | Run `wsl --install` in PowerShell as Admin, then restart your PC                                                                                                                   |
| **ERR_CONNECTION_RESET on localhost (Windows)** | WSL2's relay can intercept port 3001 via IPv6. Use `.\scripts\start.ps1` which handles this automatically, or manually run `wsl --shutdown` before `docker compose up --build -d`. |
| **Containers crash-looping**                    | Check logs: `docker compose logs backend` — usually a missing env var or DB issue                                                                                                  |
| **Frontend shows blank page**                   | Check if backend is healthy: `curl http://localhost:8001/api/health`                                                                                                               |
| **Database connection refused**                 | Wait 10-15 seconds after startup — Postgres needs time to initialize on first run                                                                                                  |
| **AI Manager reports a missing key**            | Set `DEEPSEEK_API_KEY` in `.env`, then restart the backend                                                                                                                         |
| **Workflow trigger is unavailable**             | Verify `AUTO_API_KEY`, `AUTO_WORKFLOW_ID`, and `AUTO_ACTIVE_ORG`                                                                                                                   |
| **Chat does not follow new output**             | Use **Latest**; auto-follow pauses intentionally after you scroll upward                                                                                                           |

---

## Documentation

| Document                                                 | Purpose                                                             |
| -------------------------------------------------------- | ------------------------------------------------------------------- |
| **[Command Center Guide](docs/command-center-guide.md)** | What is a Command Center, AI Policies, Insights, Manager, Workbench |
| **[Hackathon Brief](docs/hackathon-brief.md)**           | Problem statements, judging criteria                                |
| **[Design System](docs/design-system-template.md)**      | UI component patterns, colors, spacing                              |
| **[Audit System](docs/Audit%20System%20Guide.md)**       | Audit logging architecture                                          |

---

## Tech Stack

| Layer             | Technology                   | Purpose                                        |
| ----------------- | ---------------------------- | ---------------------------------------------- |
| **Backend**       | Python 3.11 + FastAPI        | API server                                     |
| **Frontend**      | Next.js 15 + React 19        | Web dashboard                                  |
| **Database**      | PostgreSQL 15                | Persistent storage                             |
| **ORM**           | SQLAlchemy 2 + Alembic       | Data modeling + migrations                     |
| **Auth**          | NextAuth.js + JWT            | Authentication (bypass-able)                   |
| **UI**            | Tailwind CSS + Framer Motion | Styling + animations                           |
| **AI**            | DeepSeek chat completions    | Grounded tool selection and response synthesis |
| **Orchestration** | Supervity Auto               | Long-running workflows and human-review forms  |
| **Markdown**      | React Markdown + remark-gfm  | Safe, readable AI Manager responses            |
| **Containers**    | Docker + Docker Compose      | Development environment                        |

