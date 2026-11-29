const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const net = require("node:net");
const bcrypt = require("bcryptjs");
const Database = require("better-sqlite3");

async function availablePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return port;
}

function sessionCookie(response, previousCookie) {
  const cookies = response.headers.getSetCookie().map((value) => value.split(";")[0]);
  return cookies.length ? cookies[cookies.length - 1] : previousCookie;
}

async function request(baseUrl, route, options = {}) {
  const headers = { Accept: "application/json" };
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.csrf) headers["X-CSRF-Token"] = options.csrf;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(baseUrl + route, {
    method: options.method || "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  return {
    response,
    payload: await response.json(),
    cookie: sessionCookie(response, options.cookie)
  };
}

test("Sales, accounting, and store roles are scoped and existing role data migrates", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "charoensup-sales-role-"));
  const databasePath = path.join(dataDir, "app.sqlite");
  const adminPassword = "Temp-Admin-Password-123!";
  const salesPassword = "Temp-Sales-Password-123!";
  const accountantPassword = "Temp-Accountant-Password-123!";
  const storePassword = "Temp-Store-Password-123!";
  const port = await availablePort();
  const baseUrl = "http://127.0.0.1:" + port;
  let serverProcess;
  let serverOutput = "";

  t.after(async () => {
    if (serverProcess && serverProcess.exitCode === null) {
      const exited = once(serverProcess, "exit");
      serverProcess.kill();
      await exited;
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const db = new Database(databasePath);
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'manager', 'staff', 'sales', 'accountant', 'store')),
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE user_reference (user_id INTEGER REFERENCES users(id));
  `);
  db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, 'admin')")
    .run("admin", "Test Admin", bcrypt.hashSync(adminPassword, 4));
  db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, 'sales')")
    .run("legacy_sales", "Legacy Sales", bcrypt.hashSync(salesPassword, 4));
  db.prepare("INSERT INTO user_reference (user_id) VALUES (1), (2)").run();
  db.close();

  serverProcess = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    cwd: path.join(__dirname, ".."),
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      HOST: "127.0.0.1",
      PORT: String(port),
      SESSION_SECRET: "test-session-secret-that-is-long-enough-123456789"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  serverProcess.stdout.on("data", (chunk) => { serverOutput += chunk.toString(); });
  serverProcess.stderr.on("data", (chunk) => { serverOutput += chunk.toString(); });

  let ready = false;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (serverProcess.exitCode !== null) throw new Error("Server failed to start: " + serverOutput);
    try {
      const response = await fetch(baseUrl + "/api/auth/me");
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(ready, "test server starts: " + serverOutput);

  let result = await request(baseUrl, "/api/auth/me");
  let adminCookie = result.cookie;
  result = await request(baseUrl, "/api/auth/login", {
    method: "POST",
    cookie: adminCookie,
    csrf: result.payload.csrfToken,
    body: { username: "admin", password: adminPassword }
  });
  assert.equal(result.response.status, 200);
  adminCookie = result.cookie;
  const adminCsrf = result.payload.csrfToken;
  result = await request(baseUrl, "/api/auth/users", {
    method: "POST",
    cookie: adminCookie,
    csrf: adminCsrf,
    body: { username: "sales_user", displayName: "Sales User", password: salesPassword, role: "sales" }
  });
  assert.equal(result.response.status, 201);
  assert.equal(result.payload.role, "sales");
  result = await request(baseUrl, "/api/auth/users", {
    method: "POST",
    cookie: adminCookie,
    csrf: adminCsrf,
    body: { username: "accountant_user", displayName: "Accountant User", password: accountantPassword, role: "accountant" }
  });
  assert.equal(result.response.status, 201);
  assert.equal(result.payload.role, "accountant");
  result = await request(baseUrl, "/api/auth/users", {
    method: "POST",
    cookie: adminCookie,
    csrf: adminCsrf,
    body: { username: "store_user", displayName: "Store User", password: storePassword, role: "store" }
  });
  assert.equal(result.response.status, 201);
  assert.equal(result.payload.role, "store");

  const adminDashboard = await request(baseUrl, "/api/dashboard", { cookie: adminCookie });
  assert.equal(adminDashboard.response.status, 200);
  assert.ok(Object.hasOwn(adminDashboard.payload, "lowStock"));
  assert.equal((await request(baseUrl, "/api/products", { cookie: adminCookie })).response.status, 200);

  result = await request(baseUrl, "/api/auth/me");
  let salesCookie = result.cookie;
  result = await request(baseUrl, "/api/auth/login", {
    method: "POST",
    cookie: salesCookie,
    csrf: result.payload.csrfToken,
    body: { username: "sales_user", password: salesPassword }
  });
  assert.equal(result.response.status, 200);
  salesCookie = result.cookie;

  const salesDashboard = await request(baseUrl, "/api/dashboard", { cookie: salesCookie });
  assert.equal(salesDashboard.response.status, 200);
  assert.equal(Object.hasOwn(salesDashboard.payload, "lowStock"), false);
  assert.equal(salesDashboard.payload.salesTrend.length, new Date().getDate());
  assert.ok(salesDashboard.payload.salesTrend.every((point) =>
    /^\d{4}-\d{2}-\d{2}$/.test(point.period) && Number.isFinite(point.sales) && point.sales >= 0
  ));
  const yearlySalesDashboard = await request(baseUrl, "/api/dashboard?period=year", { cookie: salesCookie });
  assert.equal(yearlySalesDashboard.payload.salesTrend.length, 12);
  for (const route of ["/api/auth/users"]) {
    assert.equal((await request(baseUrl, route, { cookie: salesCookie })).response.status, 403, route);
  }
  for (const route of ["/api/quotes", "/api/invoices", "/api/deliveries", "/api/reports/sales?from=2020-01-01&to=2030-01-01"]) {
    assert.equal((await request(baseUrl, route, { cookie: salesCookie })).response.status, 200, route);
  }
  assert.equal((await request(baseUrl, "/api/products", { cookie: salesCookie })).response.status, 200);
  assert.equal((await request(baseUrl, "/api/customers", { cookie: salesCookie })).response.status, 200);
  const salesProducts = await request(baseUrl, "/api/products", { cookie: salesCookie });
  const salesCustomers = await request(baseUrl, "/api/customers", { cookie: salesCookie });
  assert.ok(salesProducts.payload.length > 0);
  assert.ok(salesCustomers.payload.length > 0);
  const salesCsrf = result.payload.csrfToken;
  const createdQuote = await request(baseUrl, "/api/quotes", {
    method: "POST",
    cookie: salesCookie,
    csrf: salesCsrf,
    body: {
      customerId: salesCustomers.payload[0].id,
      issueDate: "2026-11-29",
      validUntil: "2026-12-29",
      vatMode: "excluded",
      note: "Sales role test quote",
      items: [{ productId: salesProducts.payload[0].id, quantity: 1, unitPrice: salesProducts.payload[0].price }]
    }
  });
  assert.equal(createdQuote.response.status, 201);

  result = await request(baseUrl, "/api/auth/me");
  let accountantCookie = result.cookie;
  result = await request(baseUrl, "/api/auth/login", {
    method: "POST",
    cookie: accountantCookie,
    csrf: result.payload.csrfToken,
    body: { username: "accountant_user", password: accountantPassword }
  });
  assert.equal(result.response.status, 200);
  accountantCookie = result.cookie;
  const accountantDashboard = await request(baseUrl, "/api/dashboard", { cookie: accountantCookie });
  assert.equal(accountantDashboard.response.status, 200);
  assert.equal(Object.hasOwn(accountantDashboard.payload, "lowStock"), false);
  assert.equal(Object.hasOwn(accountantDashboard.payload, "pendingQuotes"), false);
  const accountantInvoices = await request(baseUrl, "/api/invoices", { cookie: accountantCookie });
  assert.equal(accountantInvoices.response.status, 200);
  assert.ok(accountantInvoices.payload.some((invoice) => invoice.balance > 0));
  assert.equal((await request(baseUrl, "/api/accounting/payments", { cookie: accountantCookie })).response.status, 200);
  const balances = await request(baseUrl, "/api/accounting/customer-balances", { cookie: accountantCookie });
  assert.equal(balances.response.status, 200);
  assert.ok(balances.payload.every((customer) => !Object.hasOwn(customer, "phone")));
  assert.equal((await request(baseUrl, "/api/reports/sales?from=2020-01-01&to=2030-01-01", { cookie: accountantCookie })).response.status, 200);
  for (const route of ["/api/auth/users"]) {
    assert.equal((await request(baseUrl, route, { cookie: accountantCookie })).response.status, 403, route);
  }
  assert.equal((await request(baseUrl, "/api/stock/as-of?date=2026-11-29", { cookie: accountantCookie })).response.status, 200);
  assert.equal((await request(baseUrl, "/api/stock/movements", { cookie: accountantCookie })).response.status, 200);
  for (const route of ["/api/quotes", "/api/deliveries", "/api/invoices"]) {
    assert.equal((await request(baseUrl, route, { cookie: accountantCookie })).response.status, 200, route);
  }
  assert.equal((await request(baseUrl, "/api/products", { cookie: accountantCookie })).response.status, 200);
  assert.equal((await request(baseUrl, "/api/customers", { cookie: accountantCookie })).response.status, 200);
  const accountantProducts = await request(baseUrl, "/api/products", { cookie: accountantCookie });
  const accountantCustomers = await request(baseUrl, "/api/customers", { cookie: accountantCookie });
  const accountantCsrf = result.payload.csrfToken;
  const accountantQuote = await request(baseUrl, "/api/quotes", {
    method: "POST",
    cookie: accountantCookie,
    csrf: accountantCsrf,
    body: {
      customerId: accountantCustomers.payload[0].id,
      issueDate: "2026-11-29",
      validUntil: "2026-12-29",
      vatMode: "excluded",
      note: "Accountant role quote",
      items: [{ productId: accountantProducts.payload[0].id, quantity: 1, unitPrice: accountantProducts.payload[0].price }]
    }
  });
  assert.equal(accountantQuote.response.status, 201);
  const approvedQuote = await request(baseUrl, "/api/quotes/" + accountantQuote.payload.id + "/status", {
    method: "PATCH",
    cookie: accountantCookie,
    csrf: accountantCsrf,
    body: { status: "approved" }
  });
  assert.equal(approvedQuote.response.status, 200);
  const convertedQuote = await request(baseUrl, "/api/quotes/" + accountantQuote.payload.id + "/convert", {
    method: "POST",
    cookie: accountantCookie,
    csrf: accountantCsrf,
    body: { partial: false }
  });
  assert.equal(convertedQuote.response.status, 201);
  const unpaidInvoice = accountantInvoices.payload.find((invoice) => invoice.balance > 0);
  const receivedPayment = await request(baseUrl, "/api/invoices/" + unpaidInvoice.id + "/payments", {
    method: "POST",
    cookie: accountantCookie,
    csrf: result.payload.csrfToken,
    body: { amount: 10, paymentDate: "2026-11-22", method: "transfer" }
  });
  assert.equal(receivedPayment.response.status, 201);
  const paymentHistory = await request(baseUrl, "/api/accounting/payments", { cookie: accountantCookie });
  assert.ok(paymentHistory.payload.some((payment) => payment.receiptNo === receivedPayment.payload.receiptNo));

  result = await request(baseUrl, "/api/auth/me");
  let storeCookie = result.cookie;
  result = await request(baseUrl, "/api/auth/login", {
    method: "POST",
    cookie: storeCookie,
    csrf: result.payload.csrfToken,
    body: { username: "store_user", password: storePassword }
  });
  assert.equal(result.response.status, 200);
  storeCookie = result.cookie;
  const storeCsrf = result.payload.csrfToken;
  const storeDashboard = await request(baseUrl, "/api/dashboard", { cookie: storeCookie });
  assert.equal(storeDashboard.response.status, 200);
  assert.ok(Object.hasOwn(storeDashboard.payload, "lowStock"));
  const storeProducts = await request(baseUrl, "/api/products", { cookie: storeCookie });
  assert.equal(storeProducts.response.status, 200);
  assert.ok(storeProducts.payload.length > 0);
  const storeProduct = storeProducts.payload[0];
  const receivedStock = await request(baseUrl, "/api/stock/receive", {
    method: "POST",
    cookie: storeCookie,
    csrf: storeCsrf,
    body: { productId: storeProduct.id, quantity: 1, reference: "Store test receive" }
  });
  assert.equal(receivedStock.response.status, 200);
  assert.equal((await request(baseUrl, "/api/stock/movements", { cookie: storeCookie })).response.status, 200);
  assert.equal((await request(baseUrl, "/api/stock/as-of?date=2026-11-29", { cookie: storeCookie })).response.status, 200);
  for (const route of ["/api/customers", "/api/quotes", "/api/invoices", "/api/deliveries", "/api/accounting/payments", "/api/auth/users"]) {
    assert.equal((await request(baseUrl, route, { cookie: storeCookie })).response.status, 403, route);
  }

  const migratedDb = new Database(databasePath, { readonly: true });
  const migratedSchema = migratedDb.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get().sql;
  assert.match(migratedSchema, /'sales'/);
  assert.match(migratedSchema, /'accountant'/);
  assert.match(migratedSchema, /'store'/);
  assert.equal(migratedDb.prepare("SELECT role FROM users WHERE username='legacy_sales'").get().role, "sales");
  assert.deepEqual(migratedDb.pragma("foreign_key_check"), []);
  migratedDb.close();
});
