# Charoensup Wealth Manager

FastAPI application using SQLModel with MySQL or MariaDB. It serves the web frontend and API for authentication and role-based permissions, products and stock, customers, quotations, invoices, payments, deliveries, reports, and dashboard data.

## Requirements

- Python 3.10+

## First run

Open PowerShell in `backend` and install the dependencies:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
```

For XAMPP, start MySQL in the Control Panel, open phpMyAdmin, and import `schema.sql`. It creates the empty `charoensup` database and its SQLModel tables; it does not import data from the legacy SQLite file. The backend creates the first Admin account at startup.

You can also import it from PowerShell on Windows:

```powershell
cd C:\ggs\backend
.\setup-xampp.ps1
# For a custom MySQL executable or password:
.\setup-xampp.ps1 -MysqlExe "C:\xampp\mysql\bin\mysql.exe" -DatabasePassword "<password>"
```

If setting up MySQL/MariaDB manually, create the database and grant the application user access:

```sql
CREATE DATABASE charoensup CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'charoensup_app'@'127.0.0.1' IDENTIFIED BY '<choose-a-strong-password>';
GRANT ALL PRIVILEGES ON charoensup.* TO 'charoensup_app'@'127.0.0.1';
```

Database connection setup, SQLModel engine, and request sessions are in `database.py`. Set the connection settings in PowerShell. `DATABASE_URL` can be used instead of the individual `DB_*` settings:

```powershell
$env:DB_HOST = "127.0.0.1"
$env:DB_PORT = "3306"
$env:DB_NAME = "charoensup"
$env:DB_USER = "charoensup_app"
$dbPassword = Read-Host "Database password" -AsSecureString
$env:DB_PASSWORD = [Net.NetworkCredential]::new("", $dbPassword).Password
```

Set the first Admin account and session secret in the same PowerShell window. Use a unique password with at least 12 characters and a random session secret:

```powershell
$env:ADMIN_USERNAME = Read-Host "Admin username"
$password = Read-Host "Admin password" -AsSecureString
$env:ADMIN_PASSWORD = [Net.NetworkCredential]::new("", $password).Password
$bytes = New-Object byte[] 48
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($bytes)
$env:SESSION_SECRET = [Convert]::ToBase64String($bytes)
$rng.Dispose()
python -m uvicorn main:app --reload
```

## Run with Docker

Install Docker Desktop, then open PowerShell in `C:\ggs`. Docker Compose runs the FastAPI app and a separate MySQL 8.4 database. The database is stored in a named volume and is not exposed on a host port.

Create a local environment file and fill in unique values for both MySQL passwords, the first Admin password (at least 12 characters), and a random session secret of at least 32 characters:

```powershell
Copy-Item .env.example .env
notepad .env
```

Generate a session secret in PowerShell:

```powershell
$bytes = New-Object byte[] 48
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($bytes)
[Convert]::ToBase64String($bytes)
$rng.Dispose()
```

Start the app:

```powershell
docker compose up --build -d
docker compose ps
docker compose logs -f app
```

Open `http://127.0.0.1:8080/`. The default Docker port is `8080` so it can run alongside a local app on port `8000`; change `APP_PORT` in `.env` if needed. Stop the containers with `docker compose down`. This keeps the MySQL volume; `docker compose down --volumes` permanently deletes the Docker database.

Docker starts with a new, empty MySQL database. It does not import data from XAMPP or `data\app.sqlite`. The `.env` file contains credentials and is excluded from Git; do not commit it.

The first startup creates the SQLModel tables and Admin account. If the database already contains users, it must have at least one active Admin account. The server will stop with an explicit error if it does not.

The legacy file at `..\data\app.sqlite` is left untouched and is not used or imported by the backend.

## Frontend

The app serves the frontend from `..\frontend` on the same origin as the API. Open `http://127.0.0.1:8000/` to sign in; after authentication, the app page and its JavaScript, styles, and partials are served by FastAPI.

`frontend/` is the main application frontend. The `mockup/` folder is only legacy/reference code and is not served by FastAPI. From the workspace root, use:

```powershell
cd C:\ggs
.\run-main.ps1
```

## API

- OpenAPI documentation: `http://127.0.0.1:8000/docs`
- Health check: `http://127.0.0.1:8000/health`
- Monthly stock summary: `GET /api/reports/stock-monthly?month=YYYY-MM`
- Application and request-validation errors use `{ "error": { "code", "message", "details" } }` responses.

## Roles and reports

- Admin manages the system and user accounts.
- Sales creates quotations.
- Accountant converts quotations into invoices (which also create delivery records), confirms deliveries, records payments, and prints receipts.
- Warehouse / stock counter receives and adjusts stock and can view current stock, low-stock alerts, movements, and the monthly stock summary.
- Monthly sales totals are available on the dashboard. The monthly stock summary reports current stock, stock received and issued during the selected month, and the month-end balance.

An Admin can create accounts for all four roles. The first Admin is created at startup, and existing Manager/Staff accounts remain supported for compatibility.

The month-end balance is calculated from the current stock and later recorded movements. Historical balances are reliable only from the point stock movements began being recorded; no historical stock data is inferred or imported automatically.

The default session secret is for local development only. Set `SESSION_SECRET` to a random value of at least 32 characters outside local development, and do not expose the server publicly without HTTPS and additional security configuration.

## Tests

```powershell
python -m unittest discover -s tests
```
