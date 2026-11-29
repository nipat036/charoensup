require("dotenv").config();

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const Database = require("better-sqlite3");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const { z } = require("zod");

const APP_DIR = __dirname;
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(APP_DIR, "data"));
const DB_PATH = path.join(DATA_DIR, "app.sqlite");
const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 3000);
const SESSION_SECRET = process.env.SESSION_SECRET || "";
const ROLES = ["admin", "manager", "staff", "sales", "accountant", "store"];
const ROLE_LABELS = {
  admin: "Admin / Owner",
  manager: "Manager / Supervisor",
  staff: "Staff / Cashier",
  sales: "Sales / ฝ่ายขาย",
  accountant: "Accountant / ฝ่ายบัญชี",
  store: "Store / ฝ่ายคลังสินค้า"
};

class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

if (SESSION_SECRET.length < 32) {
  throw new Error("SESSION_SECRET must be set in .env and contain at least 32 characters.");
}

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'manager', 'staff', 'sales', 'accountant', 'store')),
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS customers (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    contact_name TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL DEFAULT '',
    tax_id TEXT NOT NULL DEFAULT '',
    customer_type TEXT NOT NULL DEFAULT 'retail',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    unit TEXT NOT NULL,
    price REAL NOT NULL CHECK (price >= 0),
    stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
    minimum_stock INTEGER NOT NULL DEFAULT 0 CHECK (minimum_stock >= 0),
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS quotations (
    id INTEGER PRIMARY KEY,
    quote_no TEXT NOT NULL UNIQUE,
    customer_id INTEGER NOT NULL REFERENCES customers(id),
    created_by INTEGER NOT NULL REFERENCES users(id),
    issue_date TEXT NOT NULL,
    valid_until TEXT NOT NULL,
    subtotal REAL NOT NULL,
    vat_mode TEXT NOT NULL CHECK (vat_mode IN ('none', 'included', 'excluded')),
    vat REAL NOT NULL,
    total REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'converted', 'cancelled')),
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS quotation_items (
    id INTEGER PRIMARY KEY,
    quotation_id INTEGER NOT NULL REFERENCES quotations(id),
    product_id INTEGER REFERENCES products(id),
    product_name TEXT NOT NULL,
    unit TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    unit_price REAL NOT NULL CHECK (unit_price >= 0),
    line_total REAL NOT NULL
  );
  CREATE TABLE IF NOT EXISTS invoices (
    id INTEGER PRIMARY KEY,
    invoice_no TEXT NOT NULL UNIQUE,
    quotation_id INTEGER REFERENCES quotations(id),
    customer_id INTEGER NOT NULL REFERENCES customers(id),
    created_by INTEGER NOT NULL REFERENCES users(id),
    issue_date TEXT NOT NULL,
    due_date TEXT NOT NULL,
    subtotal REAL NOT NULL,
    vat_mode TEXT NOT NULL CHECK (vat_mode IN ('none', 'included', 'excluded')),
    vat REAL NOT NULL,
    total REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'partial', 'paid')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS invoice_items (
    id INTEGER PRIMARY KEY,
    invoice_id INTEGER NOT NULL REFERENCES invoices(id),
    product_id INTEGER REFERENCES products(id),
    product_name TEXT NOT NULL,
    unit TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    quantity_shipped INTEGER NOT NULL DEFAULT 0,
    quantity_remaining INTEGER NOT NULL DEFAULT 0,
    unit_price REAL NOT NULL CHECK (unit_price >= 0),
    line_total REAL NOT NULL
  );
  CREATE TABLE IF NOT EXISTS payments (
    id INTEGER PRIMARY KEY,
    receipt_no TEXT NOT NULL UNIQUE,
    invoice_id INTEGER NOT NULL REFERENCES invoices(id),
    amount REAL NOT NULL CHECK (amount > 0),
    payment_date TEXT NOT NULL,
    method TEXT NOT NULL,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS deliveries (
    id INTEGER PRIMARY KEY,
    delivery_no TEXT NOT NULL UNIQUE,
    invoice_id INTEGER NOT NULL UNIQUE REFERENCES invoices(id),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'partial', 'delivered')),
    confirmed_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS stock_movements (
    id INTEGER PRIMARY KEY,
    product_id INTEGER NOT NULL REFERENCES products(id),
    movement_type TEXT NOT NULL CHECK (movement_type IN ('in', 'out', 'adjust')),
    quantity_delta INTEGER NOT NULL,
    reference TEXT NOT NULL DEFAULT '',
    user_id INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT PRIMARY KEY,
    sess TEXT NOT NULL,
    expires INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_expire ON sessions(expires);
  CREATE INDEX IF NOT EXISTS idx_stock_movements_created ON stock_movements(created_at);
  CREATE INDEX IF NOT EXISTS idx_invoices_issue_date ON invoices(issue_date);
`);

const usersTableSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get().sql;
if (!usersTableSql.includes("'sales'") || !usersTableSql.includes("'accountant'") || !usersTableSql.includes("'store'")) {
  db.pragma("foreign_keys = OFF");
  try {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE users_with_accounting (
        id INTEGER PRIMARY KEY,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('admin', 'manager', 'staff', 'sales', 'accountant', 'store')),
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      INSERT INTO users_with_accounting (id, username, display_name, password_hash, role, active, created_at)
        SELECT id, username, display_name, password_hash, role, active, created_at FROM users;
      DROP TABLE users;
      ALTER TABLE users_with_accounting RENAME TO users;
      COMMIT;
    `);
  } catch (error) {
    if (db.inTransaction) db.exec("ROLLBACK");
    throw error;
  } finally {
    db.pragma("foreign_keys = ON");
  }
}

class SqliteSessionStore extends session.Store {
  get(sid, callback) {
    try {
      const row = db.prepare("SELECT sess, expires FROM sessions WHERE sid = ?").get(sid);
      if (!row || row.expires <= Date.now()) {
        db.prepare("DELETE FROM sessions WHERE sid = ?").run(sid);
        callback(null, null);
        return;
      }
      callback(null, JSON.parse(row.sess));
    } catch (error) {
      callback(error);
    }
  }

  set(sid, sess, callback) {
    try {
      const expires = sess.cookie && sess.cookie.expires
        ? new Date(sess.cookie.expires).getTime()
        : Date.now() + 8 * 60 * 60 * 1000;
      db.prepare(`
        INSERT INTO sessions (sid, sess, expires) VALUES (?, ?, ?)
        ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expires = excluded.expires
      `).run(sid, JSON.stringify(sess), expires);
      if (callback) callback(null);
    } catch (error) {
      if (callback) callback(error);
    }
  }

  touch(sid, sess, callback) {
    try {
      const expires = sess.cookie && sess.cookie.expires
        ? new Date(sess.cookie.expires).getTime()
        : Date.now() + 8 * 60 * 60 * 1000;
      db.prepare("UPDATE sessions SET expires = ? WHERE sid = ?").run(expires, sid);
      if (callback) callback(null);
    } catch (error) {
      if (callback) callback(error);
    }
  }

  destroy(sid, callback) {
    try {
      db.prepare("DELETE FROM sessions WHERE sid = ?").run(sid);
      if (callback) callback(null);
    } catch (error) {
      if (callback) callback(error);
    }
  }
}

function todayIso() {
  const date = new Date();
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

function dateIso(date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

function dateOffset(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return dateIso(date);
}

function documentNumber(table, column, prefix) {
  const rows = db.prepare("SELECT " + column + " AS number FROM " + table).all();
  const previous = rows.reduce((maximum, row) => Math.max(maximum, Number(row.number.slice(-3)) || 0), 0);
  const year = String(new Date().getFullYear());
  return prefix + "-" + year + "-" + String(previous + 1).padStart(3, "0");
}

function calculateVat(subtotal, mode) {
  const vat = mode === "excluded" ? subtotal * 0.07 : mode === "included" ? subtotal - subtotal / 1.07 : 0;
  return { vat: roundMoney(vat), total: roundMoney(mode === "included" ? subtotal : subtotal + vat) };
}

function roundMoney(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function seedDatabase() {
  if (db.prepare("SELECT COUNT(*) AS count FROM users").get().count === 0) {
    const username = process.env.ADMIN_USERNAME;
    const password = process.env.ADMIN_PASSWORD;
    const minimumPasswordLength = process.env.ALLOW_WEAK_ADMIN_PASSWORD === "true" ? 5 : 12;
    if (!username || !password || password.length < minimumPasswordLength) {
      throw new Error("First run requires ADMIN_USERNAME and ADMIN_PASSWORD (at least " + minimumPasswordLength + " characters) in .env.");
    }
    const hash = bcrypt.hashSync(password, 12);
    db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, 'admin')")
      .run(username, "ผู้ดูแลระบบ", hash);
  }
  if (db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND active = 1").get().count === 0) {
    throw new Error("No active Admin account exists. Restore an Admin account before starting the server.");
  }
  const adminId = db.prepare("SELECT id FROM users WHERE role = 'admin' AND active = 1 ORDER BY id LIMIT 1").get().id;

  const productsCount = db.prepare("SELECT COUNT(*) AS count FROM products").get().count;
  if (productsCount === 0) {
    const insert = db.prepare("INSERT INTO products (name, category, unit, price, stock, minimum_stock) VALUES (?, ?, ?, ?, ?, ?)");
    [
      ["น้ำยาทำความสะอาด A", "ของใช้ในบ้าน", "แพ็ค", 320, 8, 20],
      ["กระดาษทิชชู่ 6 ม้วน", "กระดาษ", "แพ็ค", 185, 12, 25],
      ["สบู่เหลวสมุนไพร", "ของใช้ส่วนตัว", "ขวด", 89, 15, 20],
      ["ผงซักฟอกสูตรเข้มข้น", "ซักล้าง", "ถุง", 245, 42, 18],
      ["น้ำยาล้างจาน 3.8 ลิตร", "ของใช้ในบ้าน", "แกลลอน", 198, 36, 15]
    ].forEach((product) => insert.run(...product));
  }

  const customersCount = db.prepare("SELECT COUNT(*) AS count FROM customers").get().count;
  if (customersCount === 0) {
    const insert = db.prepare("INSERT INTO customers (name, contact_name, phone, tax_id, customer_type) VALUES (?, ?, ?, ?, ?)");
    [
      ["บริษัท สบายดี เทรดดิ้ง", "วราภรณ์", "02-234-5678", "0105567012345", "company"],
      ["ร้านบ้านสวน มาร์เก็ต", "สุชาติ", "081-234-5678", "", "retail"],
      ["หจก. เจริญทรัพย์พาณิชย์", "สมพร", "089-555-0182", "0103555012001", "wholesale"],
      ["บริษัท พูนผล ซัพพลาย", "มาลี", "02-555-1240", "0105567043210", "company"]
    ].forEach((customer) => insert.run(...customer));
  }

  if (db.prepare("SELECT COUNT(*) AS count FROM stock_movements").get().count === 0) {
    const insertOpeningStock = db.prepare(`
      INSERT INTO stock_movements (product_id, movement_type, quantity_delta, reference, user_id)
      SELECT id, 'in', stock, 'ยอดตั้งต้น', ? FROM products WHERE active = 1 AND stock > 0
    `);
    insertOpeningStock.run(adminId);
  }

  if (db.prepare("SELECT COUNT(*) AS count FROM quotations").get().count === 0) {
    const customerIds = new Map(db.prepare("SELECT id, name FROM customers").all().map((row) => [row.name, row.id]));
    const product = db.prepare("SELECT id, name, unit FROM products ORDER BY id LIMIT 1").get();
    const year = new Date().getFullYear();
    const quoteRows = [
      ["QT-" + year + "-084", "บริษัท สบายดี เทรดดิ้ง", dateOffset(0), dateOffset(15), 23000, "draft"],
      ["QT-" + year + "-083", "ร้านบ้านสวน มาร์เก็ต", dateOffset(-1), dateOffset(14), 17500, "approved"],
      ["QT-" + year + "-082", "หจก. เจริญทรัพย์พาณิชย์", dateOffset(-3), dateOffset(12), 40000, "converted"],
      ["QT-" + year + "-081", "บริษัท พูนผล ซัพพลาย", dateOffset(-5), dateOffset(10), 9000, "draft"]
    ];
    const quoteIds = new Map();
    const insertQuote = db.prepare(`
      INSERT INTO quotations (quote_no, customer_id, created_by, issue_date, valid_until, subtotal, vat_mode, vat, total, status)
      VALUES (?, ?, ?, ?, ?, ?, 'excluded', ?, ?, ?)
    `);
    const insertQuoteItem = db.prepare(`
      INSERT INTO quotation_items (quotation_id, product_id, product_name, unit, quantity, unit_price, line_total)
      VALUES (?, ?, ?, ?, 1, ?, ?)
    `);
    quoteRows.forEach((row) => {
      const vat = roundMoney(row[4] * 0.07);
      const quoteId = insertQuote.run(row[0], customerIds.get(row[1]), adminId, row[2], row[3], row[4], vat, roundMoney(row[4] + vat), row[5]).lastInsertRowid;
      quoteIds.set(row[0], quoteId);
      insertQuoteItem.run(quoteId, product.id, product.name, product.unit, row[4], row[4]);
    });

    const invoiceRows = [
      ["INV-" + year + "-072", "บริษัท สบายดี เทรดดิ้ง", dateOffset(0), dateOffset(3), 12500, "unpaid", "pending"],
      ["INV-" + year + "-071", "ร้านบ้านสวน มาร์เก็ต", dateOffset(-1), dateOffset(5), 17500, "unpaid", "partial"],
      ["INV-" + year + "-070", "หจก. เจริญทรัพย์พาณิชย์", dateOffset(-3), dateOffset(-1), 40000, "paid", "delivered"]
    ];
    const insertInvoice = db.prepare(`
      INSERT INTO invoices (invoice_no, quotation_id, customer_id, created_by, issue_date, due_date, subtotal, vat_mode, vat, total, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'excluded', ?, ?, ?)
    `);
    const insertInvoiceItem = db.prepare(`
      INSERT INTO invoice_items (invoice_id, product_id, product_name, unit, quantity, quantity_shipped, quantity_remaining, unit_price, line_total)
      VALUES (?, ?, ?, ?, 1, 1, 0, ?, ?)
    `);
    const insertDelivery = db.prepare("INSERT INTO deliveries (delivery_no, invoice_id, status) VALUES (?, ?, ?)");
    const invoiceIds = [];
    invoiceRows.forEach((row, index) => {
      const vat = roundMoney(row[4] * 0.07);
      const quoteId = index === 2 ? quoteIds.get("QT-" + year + "-082") : null;
      const invoiceId = insertInvoice.run(row[0], quoteId, customerIds.get(row[1]), adminId, row[2], row[3], row[4], vat, roundMoney(row[4] + vat), row[5]).lastInsertRowid;
      insertInvoiceItem.run(invoiceId, product.id, product.name, product.unit, row[4], row[4]);
      insertDelivery.run("DO-" + year + "-" + String(39 + index).padStart(3, "0"), invoiceId, row[6]);
      invoiceIds.push(invoiceId);
    });
    db.prepare("INSERT INTO payments (receipt_no, invoice_id, amount, payment_date, method, created_by) VALUES (?, ?, ?, ?, 'transfer', ?)")
      .run("RC-" + year + "-061", invoiceIds[2], roundMoney(40000 * 1.07), dateOffset(-3), adminId);
  }
}

seedDatabase();

const app = express();
app.disable("x-powered-by");
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      connectSrc: ["'self'"],
      fontSrc: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'self'"],
      imgSrc: ["'self'", "data:"],
      objectSrc: ["'none'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"]
    }
  }
}));
app.use(express.static(path.join(APP_DIR, "public")));
app.use(express.json({ limit: "1mb" }));
app.use(session({
  name: "charoensup.sid",
  secret: SESSION_SECRET,
  store: new SqliteSessionStore(),
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "strict",
    secure: false,
    maxAge: 8 * 60 * 60 * 1000
  }
}));

function validate(schema, body) {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new HttpError(400, "VALIDATION_ERROR", "กรุณาตรวจสอบข้อมูลที่กรอก", result.error.issues.map((issue) => ({
      field: issue.path.join("."),
      message: issue.message
    })));
  }
  return result.data;
}

function requireAuth(req, res, next) {
  if (!req.session.userId) {
    next(new HttpError(401, "UNAUTHENTICATED", "กรุณาเข้าสู่ระบบ"));
    return;
  }
  const user = db.prepare("SELECT id, username, display_name, role, active FROM users WHERE id = ?").get(req.session.userId);
  if (!user || !user.active) {
    req.session.destroy(() => {});
    next(new HttpError(401, "UNAUTHENTICATED", "บัญชีนี้ไม่สามารถเข้าใช้งานได้"));
    return;
  }
  req.user = user;
  next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      next(new HttpError(403, "FORBIDDEN", "บัญชีของคุณไม่มีสิทธิ์ทำรายการนี้"));
      return;
    }
    next();
  };
}

function requireCsrf(req, res, next) {
  const token = req.get("x-csrf-token");
  const expected = req.session.csrfToken;
  if (!token || !expected || token.length !== expected.length ||
      !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected))) {
    next(new HttpError(403, "CSRF_REJECTED", "คำขอหมดอายุ กรุณาโหลดหน้าใหม่แล้วลองอีกครั้ง"));
    return;
  }
  const origin = req.get("origin");
  if (origin && new URL(origin).host !== req.get("host")) {
    next(new HttpError(403, "ORIGIN_REJECTED", "ไม่อนุญาตคำขอจากแหล่งที่มานี้"));
    return;
  }
  next();
}

function userView(user) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    role: user.role,
    roleLabel: ROLE_LABELS[user.role]
  };
}

const loginLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: { code: "LOGIN_RATE_LIMIT", message: "เข้าสู่ระบบไม่สำเร็จหลายครั้ง กรุณารอสักครู่แล้วลองใหม่" } }
});

app.get("/api/auth/me", (req, res) => {
  if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(32).toString("hex");
  const user = req.session.userId
    ? db.prepare("SELECT id, username, display_name, role, active FROM users WHERE id = ?").get(req.session.userId)
    : null;
  res.json({ authenticated: Boolean(user && user.active), user: user && user.active ? userView(user) : null, csrfToken: req.session.csrfToken });
});

app.post("/api/auth/login", loginLimit, requireCsrf, (req, res, next) => {
  try {
    const input = validate(z.object({
      username: z.string().trim().min(1).max(64),
      password: z.string().min(1).max(256)
    }), req.body);
    const user = db.prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE AND active = 1").get(input.username);
    const valid = user && bcrypt.compareSync(input.password, user.password_hash);
    if (!valid) throw new HttpError(401, "INVALID_CREDENTIALS", "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง");
    req.session.regenerate((error) => {
      if (error) return next(error);
      req.session.userId = user.id;
      req.session.csrfToken = crypto.randomBytes(32).toString("hex");
      req.session.save((saveError) => {
        if (saveError) return next(saveError);
        res.json({ user: userView(user), csrfToken: req.session.csrfToken });
      });
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/auth/logout", requireCsrf, requireAuth, (req, res, next) => {
  req.session.destroy((error) => {
    if (error) return next(error);
    res.clearCookie("charoensup.sid", { httpOnly: true, sameSite: "strict", secure: false });
    res.json({ ok: true });
  });
});

app.get("/api/auth/users", requireAuth, requireRole("admin"), (req, res) => {
  const users = db.prepare("SELECT id, username, display_name, role, active, created_at FROM users ORDER BY id").all();
  res.json(users.map((user) => ({ ...userView(user), active: Boolean(user.active), createdAt: user.created_at })));
});

app.post("/api/auth/users", requireAuth, requireRole("admin"), requireCsrf, (req, res, next) => {
  try {
    const input = validate(z.object({
      username: z.string().trim().min(3).max(64).regex(/^[A-Za-z0-9._-]+$/),
      displayName: z.string().trim().min(1).max(100),
      password: z.string().min(12).max(256),
      role: z.enum(["manager", "staff", "sales", "accountant", "store"])
    }), req.body);
    const result = db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)")
      .run(input.username, input.displayName, bcrypt.hashSync(input.password, 12), input.role);
    res.status(201).json(userView(db.prepare("SELECT * FROM users WHERE id = ?").get(result.lastInsertRowid)));
  } catch (error) {
    if (String(error.message).includes("UNIQUE constraint failed")) {
      next(new HttpError(409, "USERNAME_TAKEN", "ชื่อผู้ใช้นี้มีอยู่แล้ว"));
      return;
    }
    next(error);
  }
});

app.patch("/api/auth/users/:id/active", requireAuth, requireRole("admin"), requireCsrf, (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const input = validate(z.object({ active: z.boolean() }), req.body);
    if (id === req.user.id && !input.active) throw new HttpError(400, "CANNOT_DISABLE_SELF", "ไม่สามารถปิดใช้งานบัญชีที่กำลังเข้าสู่ระบบ");
    const result = db.prepare("UPDATE users SET active = ? WHERE id = ?").run(input.active ? 1 : 0, id);
    if (!result.changes) throw new HttpError(404, "NOT_FOUND", "ไม่พบผู้ใช้");
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.use("/api", requireAuth, (req, res, next) => {
  if (req.user.role === "sales") {
    const allowedRoutes = [
      ["GET", /^\/dashboard$/],
      ["GET", /^\/quotes$/],
      ["GET", /^\/customers$/],
      ["GET", /^\/products$/],
      ["GET", /^\/categories$/],
      ["POST", /^\/quotes$/],
      ["GET", /^\/invoices$/],
      ["GET", /^\/invoices\/\d+\/payments$/],
      ["GET", /^\/deliveries$/],
      ["GET", /^\/reports\/sales$/]
    ];
    if (!allowedRoutes.some(([method, path]) => req.method === method && path.test(req.path))) {
      next(new HttpError(403, "FORBIDDEN", "บัญชี Sales ดูได้เฉพาะยอดขายและเอกสาร"));
      return;
    }
  }
  if (req.user.role === "store") {
    const allowedRoutes = [
      ["GET", /^\/dashboard$/],
      ["GET", /^\/products$/],
      ["GET", /^\/categories$/],
      ["GET", /^\/stock\/movements$/],
      ["GET", /^\/stock\/as-of$/],
      ["POST", /^\/stock\/receive$/],
      ["POST", /^\/stock\/adjust$/]
    ];
    if (!allowedRoutes.some(([method, path]) => req.method === method && path.test(req.path))) {
      next(new HttpError(403, "FORBIDDEN", "บัญชีฝ่ายคลังเข้าถึงได้เฉพาะข้อมูลสินค้าคงคลัง"));
      return;
    }
  }
  if (req.user.role === "accountant") {
    const allowedRoutes = [
      ["GET", /^\/dashboard$/],
      ["GET", /^\/quotes$/],
      ["GET", /^\/customers$/],
      ["GET", /^\/products$/],
      ["GET", /^\/categories$/],
      ["POST", /^\/quotes$/],
      ["PATCH", /^\/quotes\/\d+\/status$/],
      ["POST", /^\/quotes\/\d+\/convert$/],
      ["GET", /^\/invoices$/],
      ["GET", /^\/invoices\/\d+\/payments$/],
      ["GET", /^\/deliveries$/],
      ["GET", /^\/accounting\/payments$/],
      ["GET", /^\/accounting\/customer-balances$/],
      ["GET", /^\/reports\/sales$/],
      ["GET", /^\/stock\/as-of$/],
      ["GET", /^\/stock\/movements$/],
      ["POST", /^\/invoices\/\d+\/payments$/]
    ];
    if (!allowedRoutes.some(([method, path]) => req.method === method && path.test(req.path))) {
      next(new HttpError(403, "FORBIDDEN", "บัญชีฝ่ายบัญชีเข้าถึงได้เฉพาะข้อมูลการเงิน"));
      return;
    }
  }
  next();
});

app.get("/api/products", requireAuth, (req, res) => {
  res.json(db.prepare("SELECT id, name, category, unit, price, stock, minimum_stock AS minimumStock FROM products WHERE active = 1 ORDER BY name").all());
});

const productSchema = z.object({
  name: z.string().trim().min(1).max(120),
  category: z.string().trim().min(1).max(80),
  unit: z.string().trim().min(1).max(30),
  price: z.number().finite().min(0),
  minimumStock: z.number().int().min(0)
});

app.post("/api/products", requireAuth, requireRole("admin"), requireCsrf, (req, res, next) => {
  try {
    const input = validate(productSchema, req.body);
    const result = db.prepare("INSERT INTO products (name, category, unit, price, minimum_stock) VALUES (?, ?, ?, ?, ?)")
      .run(input.name, input.category, input.unit, input.price, input.minimumStock);
    res.status(201).json(db.prepare("SELECT id, name, category, unit, price, stock, minimum_stock AS minimumStock FROM products WHERE id = ?").get(result.lastInsertRowid));
  } catch (error) {
    next(error);
  }
});

app.put("/api/products/:id", requireAuth, requireRole("admin"), requireCsrf, (req, res, next) => {
  try {
    const input = validate(productSchema, req.body);
    const result = db.prepare("UPDATE products SET name = ?, category = ?, unit = ?, price = ?, minimum_stock = ? WHERE id = ? AND active = 1")
      .run(input.name, input.category, input.unit, input.price, input.minimumStock, Number(req.params.id));
    if (!result.changes) throw new HttpError(404, "NOT_FOUND", "ไม่พบสินค้า");
    res.json(db.prepare("SELECT id, name, category, unit, price, stock, minimum_stock AS minimumStock FROM products WHERE id = ?").get(Number(req.params.id)));
  } catch (error) {
    next(error);
  }
});

app.delete("/api/products/:id", requireAuth, requireRole("admin"), requireCsrf, (req, res, next) => {
  try {
    const result = db.prepare("UPDATE products SET active = 0 WHERE id = ? AND active = 1").run(Number(req.params.id));
    if (!result.changes) throw new HttpError(404, "NOT_FOUND", "ไม่พบสินค้า");
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.get("/api/categories", requireAuth, (req, res) => {
  res.json(db.prepare("SELECT DISTINCT category AS name FROM products WHERE active = 1 ORDER BY category").all());
});

function saveStockMovement({ productId, delta, type, reference, userId }) {
  const update = db.prepare("UPDATE products SET stock = stock + ? WHERE id = ? AND active = 1 AND stock + ? >= 0");
  const result = update.run(delta, productId, delta);
  if (!result.changes) {
    const product = db.prepare("SELECT name, stock FROM products WHERE id = ? AND active = 1").get(productId);
    if (!product) throw new HttpError(404, "PRODUCT_NOT_FOUND", "ไม่พบสินค้า");
    throw new HttpError(409, "INSUFFICIENT_STOCK", "จำนวนคงเหลือไม่เพียงพอ", { product: product.name, available: product.stock });
  }
  db.prepare("INSERT INTO stock_movements (product_id, movement_type, quantity_delta, reference, user_id) VALUES (?, ?, ?, ?, ?)")
    .run(productId, type, delta, reference || "", userId);
}

app.post("/api/stock/receive", requireAuth, requireRole("admin", "manager", "store"), requireCsrf, (req, res, next) => {
  try {
    const input = validate(z.object({
      productId: z.number().int().positive(),
      quantity: z.number().int().positive(),
      reference: z.string().trim().max(120).optional().default("")
    }), req.body);
    db.transaction(() => saveStockMovement({
      productId: input.productId,
      delta: input.quantity,
      type: "in",
      reference: input.reference || "รับสินค้าเข้าคลัง",
      userId: req.user.id
    }))();
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.post("/api/stock/adjust", requireAuth, requireRole("admin", "manager", "store"), requireCsrf, (req, res, next) => {
  try {
    const input = validate(z.object({
      productId: z.number().int().positive(),
      newStock: z.number().int().min(0),
      reference: z.string().trim().max(120).optional().default("")
    }), req.body);
    db.transaction(() => {
      const product = db.prepare("SELECT stock FROM products WHERE id = ? AND active = 1").get(input.productId);
      if (!product) throw new HttpError(404, "PRODUCT_NOT_FOUND", "ไม่พบสินค้า");
      const delta = input.newStock - product.stock;
      if (delta) saveStockMovement({ productId: input.productId, delta, type: "adjust", reference: input.reference || "ปรับยอดสต็อก", userId: req.user.id });
    })();
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.get("/api/stock/movements", requireAuth, requireRole("admin", "manager", "store", "accountant"), (req, res) => {
  const rows = db.prepare(`
    SELECT m.id, m.movement_type AS type, m.quantity_delta AS quantityDelta, m.reference,
      m.created_at AS createdAt, p.name AS productName, p.unit, u.display_name AS userName
    FROM stock_movements m JOIN products p ON p.id = m.product_id
    LEFT JOIN users u ON u.id = m.user_id
    ORDER BY m.id DESC LIMIT 100
  `).all();
  res.json(rows);
});

app.get("/api/stock/as-of", requireAuth, requireRole("admin", "manager", "store", "accountant"), (req, res, next) => {
  try {
    const date = validate(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }), req.query).date;
    const rows = db.prepare(`
      SELECT p.id, p.name, p.category, p.unit, p.minimum_stock AS minimumStock, p.price,
        p.stock - COALESCE(SUM(CASE WHEN date(m.created_at) > date(?) THEN m.quantity_delta ELSE 0 END), 0) AS stock
      FROM products p LEFT JOIN stock_movements m ON m.product_id = p.id
      WHERE p.active = 1 GROUP BY p.id ORDER BY p.name
    `).all(date);
    res.json(rows);
  } catch (error) {
    next(error);
  }
});

app.get("/api/customers", requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT c.id, c.name, c.contact_name AS contactName, c.phone, c.email, c.address,
      c.tax_id AS taxId, c.customer_type AS type, c.active,
      COALESCE(SUM(i.total - COALESCE(paid.amount, 0)), 0) AS balance
    FROM customers c
    LEFT JOIN invoices i ON i.customer_id = c.id AND i.status != 'paid'
    LEFT JOIN (SELECT invoice_id, SUM(amount) AS amount FROM payments GROUP BY invoice_id) paid ON paid.invoice_id = i.id
    WHERE c.active = 1 GROUP BY c.id ORDER BY c.name
  `).all();
  res.json(rows);
});

const customerSchema = z.object({
  name: z.string().trim().min(1).max(160),
  contactName: z.string().trim().max(100).optional().default(""),
  phone: z.string().trim().max(40).optional().default(""),
  email: z.string().trim().max(120).optional().default(""),
  address: z.string().trim().max(500).optional().default(""),
  taxId: z.string().trim().max(20).optional().default(""),
  type: z.enum(["retail", "wholesale", "company"]).default("retail")
});

app.post("/api/customers", requireAuth, requireRole("admin", "manager"), requireCsrf, (req, res, next) => {
  try {
    const input = validate(customerSchema, req.body);
    const result = db.prepare(`
      INSERT INTO customers (name, contact_name, phone, email, address, tax_id, customer_type)
      VALUES (@name, @contactName, @phone, @email, @address, @taxId, @type)
    `).run(input);
    res.status(201).json(db.prepare("SELECT id, name, contact_name AS contactName, phone, email, address, tax_id AS taxId, customer_type AS type FROM customers WHERE id = ?").get(result.lastInsertRowid));
  } catch (error) {
    next(error);
  }
});

app.put("/api/customers/:id", requireAuth, requireRole("admin", "manager"), requireCsrf, (req, res, next) => {
  try {
    const input = validate(customerSchema, req.body);
    const result = db.prepare(`
      UPDATE customers SET name=@name, contact_name=@contactName, phone=@phone, email=@email,
        address=@address, tax_id=@taxId, customer_type=@type WHERE id=@id AND active=1
    `).run({ ...input, id: Number(req.params.id) });
    if (!result.changes) throw new HttpError(404, "NOT_FOUND", "ไม่พบลูกค้า");
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.delete("/api/customers/:id", requireAuth, requireRole("admin"), requireCsrf, (req, res, next) => {
  try {
    const result = db.prepare("UPDATE customers SET active = 0 WHERE id = ? AND active = 1").run(Number(req.params.id));
    if (!result.changes) throw new HttpError(404, "NOT_FOUND", "ไม่พบลูกค้า");
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

const quoteSchema = z.object({
  customerId: z.number().int().positive(),
  issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  vatMode: z.enum(["none", "included", "excluded"]),
  note: z.string().max(1000).optional().default(""),
  items: z.array(z.object({
    productId: z.number().int().positive(),
    quantity: z.number().int().positive(),
    unitPrice: z.number().finite().min(0)
  })).min(1).max(100)
});

app.get("/api/quotes", requireAuth, (req, res) => {
  res.json(db.prepare(`
    SELECT q.id, q.quote_no AS quoteNo, q.customer_id AS customerId, c.name AS customerName,
      q.issue_date AS issueDate, q.valid_until AS validUntil, q.subtotal, q.vat_mode AS vatMode,
      q.vat, q.total, q.status, q.note
    FROM quotations q JOIN customers c ON c.id = q.customer_id ORDER BY q.id DESC
  `).all());
});

app.post("/api/quotes", requireAuth, requireCsrf, (req, res, next) => {
  try {
    const input = validate(quoteSchema, req.body);
    const quoteId = db.transaction(() => {
      const customer = db.prepare("SELECT id FROM customers WHERE id = ? AND active = 1").get(input.customerId);
      if (!customer) throw new HttpError(404, "CUSTOMER_NOT_FOUND", "ไม่พบลูกค้า");
      const lookupProduct = db.prepare("SELECT id, name, unit, price FROM products WHERE id = ? AND active = 1");
      const items = input.items.map((item) => {
        const product = lookupProduct.get(item.productId);
        if (!product) throw new HttpError(404, "PRODUCT_NOT_FOUND", "ไม่พบสินค้าในรายการ");
        return { ...item, product, lineTotal: roundMoney(item.quantity * item.unitPrice) };
      });
      const subtotal = roundMoney(items.reduce((sum, item) => sum + item.lineTotal, 0));
      const { vat, total } = calculateVat(subtotal, input.vatMode);
      const quoteNo = documentNumber("quotations", "quote_no", "QT");
      const result = db.prepare(`
        INSERT INTO quotations (quote_no, customer_id, created_by, issue_date, valid_until, subtotal, vat_mode, vat, total, note)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(quoteNo, input.customerId, req.user.id, input.issueDate, input.validUntil, subtotal, input.vatMode, vat, total, input.note);
      const insertItem = db.prepare(`
        INSERT INTO quotation_items (quotation_id, product_id, product_name, unit, quantity, unit_price, line_total)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      items.forEach((item) => insertItem.run(result.lastInsertRowid, item.product.id, item.product.name, item.product.unit, item.quantity, item.unitPrice, item.lineTotal));
      return result.lastInsertRowid;
    })();
    res.status(201).json(db.prepare(`
      SELECT q.id, q.quote_no AS quoteNo, q.customer_id AS customerId, c.name AS customerName,
        q.issue_date AS issueDate, q.valid_until AS validUntil, q.subtotal, q.vat_mode AS vatMode, q.vat, q.total, q.status
      FROM quotations q JOIN customers c ON c.id = q.customer_id WHERE q.id = ?
    `).get(quoteId));
  } catch (error) {
    next(error);
  }
});

app.patch("/api/quotes/:id/status", requireAuth, requireRole("admin", "manager", "accountant"), requireCsrf, (req, res, next) => {
  try {
    const input = validate(z.object({ status: z.enum(["approved", "cancelled"]) }), req.body);
    const result = db.prepare("UPDATE quotations SET status = ? WHERE id = ? AND status = 'draft'").run(input.status, Number(req.params.id));
    if (!result.changes) throw new HttpError(409, "QUOTE_STATUS_CONFLICT", "ใบเสนอราคาไม่อยู่ในสถานะที่แก้ไขได้");
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.post("/api/quotes/:id/convert", requireAuth, requireRole("admin", "manager", "accountant"), requireCsrf, (req, res, next) => {
  try {
    const input = validate(z.object({ partial: z.boolean().default(false), dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }), req.body);
    const result = db.transaction(() => {
      const quote = db.prepare("SELECT * FROM quotations WHERE id = ?").get(Number(req.params.id));
      if (!quote || quote.status === "cancelled") throw new HttpError(404, "QUOTE_NOT_FOUND", "ไม่พบใบเสนอราคา");
      if (quote.status === "converted") throw new HttpError(409, "QUOTE_ALREADY_CONVERTED", "ใบเสนอราคานี้ถูกแปลงแล้ว");
      const items = db.prepare(`
        SELECT qi.*, p.stock FROM quotation_items qi JOIN products p ON p.id = qi.product_id
        WHERE qi.quotation_id = ?
      `).all(quote.id);
      const insufficient = items.filter((item) => item.stock < item.quantity).map((item) => ({
        productId: item.product_id,
        productName: item.product_name,
        requested: item.quantity,
        available: item.stock,
        unit: item.unit
      }));
      if (insufficient.length && !input.partial) {
        throw new HttpError(409, "INSUFFICIENT_STOCK", "สต็อกสินค้าไม่เพียงพอ", { items: insufficient });
      }
      const prepared = items.map((item) => ({
        ...item,
        shipped: input.partial ? Math.min(item.quantity, item.stock) : item.quantity
      }));
      const subtotal = roundMoney(prepared.reduce((sum, item) => sum + item.shipped * item.unit_price, 0));
      if (subtotal <= 0) throw new HttpError(409, "NO_AVAILABLE_ITEMS", "ไม่มีสินค้าในสต็อกที่พร้อมจัดส่ง");
      const { vat, total } = calculateVat(subtotal, quote.vat_mode);
      const invoiceNo = documentNumber("invoices", "invoice_no", "INV");
      const dueDate = input.dueDate || quote.issue_date;
      const invoiceResult = db.prepare(`
        INSERT INTO invoices (invoice_no, quotation_id, customer_id, created_by, issue_date, due_date, subtotal, vat_mode, vat, total)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(invoiceNo, quote.id, quote.customer_id, req.user.id, quote.issue_date, dueDate, subtotal, quote.vat_mode, vat, total);
      const invoiceId = invoiceResult.lastInsertRowid;
      const insertInvoiceItem = db.prepare(`
        INSERT INTO invoice_items (invoice_id, product_id, product_name, unit, quantity, quantity_shipped, quantity_remaining, unit_price, line_total)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertDelivery = db.prepare("INSERT INTO deliveries (delivery_no, invoice_id, status) VALUES (?, ?, ?)");
      const deliveryResult = insertDelivery.run(
        documentNumber("deliveries", "delivery_no", "DO"),
        invoiceId,
        insufficient.length ? "partial" : "pending"
      );
      const deliveryId = deliveryResult.lastInsertRowid;
      const insertMovement = db.prepare(`
        INSERT INTO stock_movements (product_id, movement_type, quantity_delta, reference, user_id)
        VALUES (?, 'out', ?, ?, ?)
      `);
      const updateStock = db.prepare("UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?");
      prepared.forEach((item) => {
        insertInvoiceItem.run(invoiceId, item.product_id, item.product_name, item.unit, item.quantity, item.shipped, item.quantity - item.shipped, item.unit_price, roundMoney(item.shipped * item.unit_price));
        if (item.shipped) {
          updateStock.run(item.shipped, item.product_id, item.shipped);
          insertMovement.run(item.product_id, -item.shipped, invoiceNo, req.user.id);
        }
      });
      db.prepare("UPDATE quotations SET status = 'converted' WHERE id = ?").run(quote.id);
      return {
        invoiceId,
        invoiceNo,
        deliveryId,
        deliveryNo: db.prepare("SELECT delivery_no FROM deliveries WHERE id = ?").get(deliveryId).delivery_no,
        partial: insufficient.length > 0,
        missingItems: insufficient
      };
    })();
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

app.get("/api/invoices", requireAuth, (req, res) => {
  res.json(db.prepare(`
    SELECT i.id, i.invoice_no AS invoiceNo, i.quotation_id AS quotationId, i.customer_id AS customerId,
      c.name AS customerName, i.issue_date AS issueDate, i.due_date AS dueDate, i.subtotal,
      i.vat_mode AS vatMode, i.vat, i.total, i.status,
      COALESCE(SUM(p.amount), 0) AS paid,
      MAX(0, i.total - COALESCE(SUM(p.amount), 0)) AS balance
    FROM invoices i JOIN customers c ON c.id = i.customer_id
    LEFT JOIN payments p ON p.invoice_id = i.id
    GROUP BY i.id ORDER BY i.id DESC
  `).all());
});

app.get("/api/invoices/:id/payments", requireAuth, (req, res, next) => {
  try {
    const invoice = db.prepare("SELECT id FROM invoices WHERE id = ?").get(Number(req.params.id));
    if (!invoice) throw new HttpError(404, "INVOICE_NOT_FOUND", "ไม่พบใบแจ้งหนี้");
    res.json(db.prepare(`
      SELECT receipt_no AS receiptNo, amount, payment_date AS paymentDate, method
      FROM payments WHERE invoice_id = ? ORDER BY id
    `).all(invoice.id));
  } catch (error) {
    next(error);
  }
});

app.post("/api/invoices/:id/payments", requireAuth, requireRole("admin", "manager", "staff", "accountant"), requireCsrf, (req, res, next) => {
  try {
    const input = validate(z.object({
      amount: z.number().finite().positive(),
      paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      method: z.enum(["cash", "transfer", "cheque", "other"])
    }), req.body);
    const payment = db.transaction(() => {
      const invoice = db.prepare("SELECT * FROM invoices WHERE id = ?").get(Number(req.params.id));
      if (!invoice) throw new HttpError(404, "INVOICE_NOT_FOUND", "ไม่พบใบแจ้งหนี้");
      const paid = db.prepare("SELECT COALESCE(SUM(amount), 0) AS amount FROM payments WHERE invoice_id = ?").get(invoice.id).amount;
      const balance = roundMoney(invoice.total - paid);
      if (input.amount > balance + 0.001) throw new HttpError(409, "PAYMENT_EXCEEDS_BALANCE", "ยอดรับชำระเกินยอดคงค้าง", { balance });
      const receiptNo = documentNumber("payments", "receipt_no", "RC");
      db.prepare("INSERT INTO payments (receipt_no, invoice_id, amount, payment_date, method, created_by) VALUES (?, ?, ?, ?, ?, ?)")
        .run(receiptNo, invoice.id, roundMoney(input.amount), input.paymentDate, input.method, req.user.id);
      const paidAfter = paid + input.amount;
      const status = paidAfter >= invoice.total - 0.001 ? "paid" : "partial";
      db.prepare("UPDATE invoices SET status = ? WHERE id = ?").run(status, invoice.id);
      return { receiptNo, status, balance: roundMoney(invoice.total - paidAfter) };
    })();
    res.status(201).json(payment);
  } catch (error) {
    next(error);
  }
});

app.get("/api/accounting/payments", requireAuth, requireRole("admin", "manager", "accountant"), (req, res) => {
  res.json(db.prepare(`
    SELECT p.id, p.receipt_no AS receiptNo, i.invoice_no AS invoiceNo, c.name AS customerName,
      p.payment_date AS paymentDate, p.method, p.amount
    FROM payments p
    JOIN invoices i ON i.id = p.invoice_id
    JOIN customers c ON c.id = i.customer_id
    ORDER BY p.payment_date DESC, p.id DESC
    LIMIT 500
  `).all());
});

app.get("/api/accounting/customer-balances", requireAuth, requireRole("admin", "manager", "accountant"), (req, res) => {
  res.json(db.prepare(`
    SELECT c.id, c.name, COUNT(b.invoice_id) AS outstandingInvoices, COALESCE(SUM(b.balance), 0) AS balance
    FROM customers c
    LEFT JOIN (
      SELECT i.id AS invoice_id, i.customer_id,
        MAX(0, i.total - COALESCE(SUM(p.amount), 0)) AS balance
      FROM invoices i
      LEFT JOIN payments p ON p.invoice_id = i.id
      GROUP BY i.id
    ) b ON b.customer_id = c.id AND b.balance > 0
    WHERE c.active = 1
    GROUP BY c.id
    HAVING balance > 0
    ORDER BY balance DESC, c.name
  `).all());
});

app.get("/api/deliveries", requireAuth, (req, res) => {
  res.json(db.prepare(`
    SELECT d.id, d.delivery_no AS deliveryNo, d.invoice_id AS invoiceId, i.invoice_no AS invoiceNo,
      c.name AS customerName, d.status, d.created_at AS createdAt,
      SUM(CASE WHEN ii.quantity_remaining > 0 THEN 1 ELSE 0 END) AS pendingItems
    FROM deliveries d JOIN invoices i ON i.id = d.invoice_id
    JOIN customers c ON c.id = i.customer_id
    LEFT JOIN invoice_items ii ON ii.invoice_id = i.id
    GROUP BY d.id ORDER BY d.id DESC
  `).all());
});

app.post("/api/deliveries/:id/confirm", requireAuth, requireRole("admin", "manager"), requireCsrf, (req, res, next) => {
  try {
    const input = validate(z.object({ partial: z.boolean().default(false) }), req.body);
    const result = db.transaction(() => {
      const delivery = db.prepare("SELECT * FROM deliveries WHERE id = ?").get(Number(req.params.id));
      if (!delivery || delivery.status === "delivered") throw new HttpError(404, "DELIVERY_NOT_FOUND", "ไม่พบรายการที่รอยืนยันจัดส่ง");
      const items = db.prepare(`
        SELECT ii.*, p.stock FROM invoice_items ii JOIN products p ON p.id = ii.product_id
        WHERE ii.invoice_id = ? AND ii.quantity_remaining > 0
      `).all(delivery.invoice_id);
      const insufficient = items.filter((item) => item.stock < item.quantity_remaining).map((item) => ({
        productName: item.product_name,
        requested: item.quantity_remaining,
        available: item.stock,
        unit: item.unit
      }));
      if (insufficient.length && !input.partial) {
        throw new HttpError(409, "INSUFFICIENT_STOCK", "สต็อกสำหรับรายการค้างส่งยังไม่เพียงพอ", { items: insufficient });
      }
      const updateItem = db.prepare("UPDATE invoice_items SET quantity_shipped = ?, quantity_remaining = ?, line_total = ? WHERE id = ?");
      const updateStock = db.prepare("UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?");
      const insertMovement = db.prepare(`
        INSERT INTO stock_movements (product_id, movement_type, quantity_delta, reference, user_id)
        VALUES (?, 'out', ?, ?, ?)
      `);
      items.forEach((item) => {
        const shipped = input.partial ? Math.min(item.quantity_remaining, item.stock) : item.quantity_remaining;
        if (shipped <= 0) return;
        updateItem.run(item.quantity_shipped + shipped, item.quantity_remaining - shipped, roundMoney((item.quantity_shipped + shipped) * item.unit_price), item.id);
        updateStock.run(shipped, item.product_id, shipped);
        insertMovement.run(item.product_id, -shipped, delivery.delivery_no, req.user.id);
      });
      const remaining = db.prepare("SELECT COUNT(*) AS count FROM invoice_items WHERE invoice_id = ? AND quantity_remaining > 0").get(delivery.invoice_id).count;
      const status = remaining ? "partial" : "delivered";
      db.prepare("UPDATE deliveries SET status = ?, confirmed_at = CURRENT_TIMESTAMP WHERE id = ?").run(status, delivery.id);
      const invoice = db.prepare("SELECT * FROM invoices WHERE id = ?").get(delivery.invoice_id);
      const lines = db.prepare("SELECT SUM(line_total) AS subtotal FROM invoice_items WHERE invoice_id = ?").get(invoice.id);
      const subtotal = roundMoney(lines.subtotal || 0);
      const totals = calculateVat(subtotal, invoice.vat_mode);
      db.prepare("UPDATE invoices SET subtotal = ?, vat = ?, total = ? WHERE id = ?").run(subtotal, totals.vat, totals.total, invoice.id);
      const paid = db.prepare("SELECT COALESCE(SUM(amount), 0) AS amount FROM payments WHERE invoice_id = ?").get(invoice.id).amount;
      const invoiceStatus = paid >= totals.total - 0.001 ? "paid" : paid > 0 ? "partial" : "unpaid";
      db.prepare("UPDATE invoices SET status = ? WHERE id = ?").run(invoiceStatus, invoice.id);
      return { status, remainingItems: remaining };
    })();
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.get("/api/reports/sales", requireAuth, requireRole("admin", "manager", "accountant", "sales"), (req, res, next) => {
  try {
    const input = validate(z.object({
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      category: z.string().max(80).optional()
    }), req.query);
    const rows = db.prepare(`
      SELECT ii.product_id AS productId, ii.product_name AS productName, ii.unit,
        p.category, SUM(ii.quantity_shipped) AS quantity, SUM(ii.line_total) AS sales
      FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id
      JOIN products p ON p.id = ii.product_id
      WHERE i.issue_date BETWEEN ? AND ? AND (? = '' OR p.category = ?)
      GROUP BY ii.product_id ORDER BY sales DESC
    `).all(input.from, input.to, input.category || "", input.category || "");
    const totals = db.prepare(`
      SELECT COUNT(DISTINCT i.id) AS invoiceCount, COALESCE(SUM(ii.line_total), 0) AS sales
      FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id JOIN products p ON p.id = ii.product_id
      WHERE i.issue_date BETWEEN ? AND ? AND (? = '' OR p.category = ?)
    `).get(input.from, input.to, input.category || "", input.category || "");
    res.json({ ...totals, products: rows });
  } catch (error) {
    next(error);
  }
});

app.get("/api/dashboard", requireAuth, (req, res, next) => {
  try {
    const period = validate(z.object({ period: z.enum(["month", "week", "year"]).optional().default("month") }), req.query).period;
    const now = new Date();
    const to = todayIso();
    let from;
    let previousFrom;
    let previousTo;
    if (period === "year") {
      from = [now.getFullYear(), "01", "01"].join("-");
      previousFrom = [now.getFullYear() - 1, "01", "01"].join("-");
      const previousDate = new Date(now.getFullYear() - 1, now.getMonth(), Math.min(now.getDate(), new Date(now.getFullYear() - 1, now.getMonth() + 1, 0).getDate()));
      previousTo = dateIso(previousDate);
    } else if (period === "week") {
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const weekday = (start.getDay() + 6) % 7;
      start.setDate(start.getDate() - weekday);
      from = dateIso(start);
      const lastWeekStart = new Date(start);
      lastWeekStart.setDate(lastWeekStart.getDate() - 7);
      previousFrom = dateIso(lastWeekStart);
      const lastWeekEnd = new Date(start);
      lastWeekEnd.setDate(lastWeekEnd.getDate() - 1);
      previousTo = dateIso(lastWeekEnd);
    } else {
      from = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), "01"].join("-");
      const previousMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      previousFrom = dateIso(previousMonth);
      previousTo = dateIso(new Date(previousMonth.getFullYear(), previousMonth.getMonth(), Math.min(now.getDate(), new Date(previousMonth.getFullYear(), previousMonth.getMonth() + 1, 0).getDate())));
    }
    const sales = db.prepare("SELECT COALESCE(SUM(total), 0) AS value, COUNT(*) AS count FROM invoices WHERE issue_date BETWEEN ? AND ?")
      .get(from, to);
    const previousSales = db.prepare("SELECT COALESCE(SUM(total), 0) AS value FROM invoices WHERE issue_date BETWEEN ? AND ?")
      .get(previousFrom, previousTo).value;
    const trendGrouping = period === "year" ? "substr(issue_date, 1, 7)" : "issue_date";
    const trendRows = db.prepare(`
      SELECT ${trendGrouping} AS bucket, COALESCE(SUM(total), 0) AS sales
      FROM invoices WHERE issue_date BETWEEN ? AND ?
      GROUP BY bucket
    `).all(from, to);
    const trendSalesByBucket = new Map(trendRows.map((row) => [row.bucket, row.sales]));
    const trendBuckets = [];
    if (period === "year") {
      for (let month = 1; month <= 12; month += 1) {
        trendBuckets.push([now.getFullYear(), String(month).padStart(2, "0")].join("-"));
      }
    } else {
      const current = new Date(from + "T00:00:00");
      const end = new Date(to + "T00:00:00");
      while (current <= end) {
        trendBuckets.push(dateIso(current));
        current.setDate(current.getDate() + 1);
      }
    }
    const salesTrend = trendBuckets.map((bucket) => ({
      period: bucket,
      sales: trendSalesByBucket.get(bucket) || 0
    }));
    const outstanding = db.prepare(`
      SELECT COALESCE(SUM(MAX(0, i.total - COALESCE(p.amount, 0))), 0) AS value, COUNT(*) AS count
      FROM invoices i LEFT JOIN (SELECT invoice_id, SUM(amount) AS amount FROM payments GROUP BY invoice_id) p ON p.invoice_id = i.id
      WHERE i.status != 'paid'
    `).get();
    const status = db.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN i.status = 'paid' THEN i.total ELSE 0 END), 0) AS paid,
        SUM(CASE WHEN i.status != 'paid' AND i.due_date < ? THEN 1 ELSE 0 END) AS overdue
      FROM invoices i
    `).get(to);
    const summary = {
      sales: sales.value,
      orders: sales.count,
      previousSales: previousSales,
      salesTrend,
      outstanding: outstanding.value,
      outstandingCount: outstanding.count,
      paid: status.paid,
      overdueInvoices: status.overdue || 0
    };
    if (req.user.role !== "accountant") {
      summary.pendingQuotes = db.prepare("SELECT COUNT(*) AS count FROM quotations WHERE status IN ('draft', 'approved')").get().count;
    }
    if (req.user.role !== "sales" && req.user.role !== "accountant") {
      const stock = db.prepare("SELECT COUNT(*) AS count FROM products WHERE active = 1 AND stock < minimum_stock").get();
      summary.lowStock = stock.count;
    }
    res.json(summary);
  } catch (error) {
    next(error);
  }
});

app.use("/api", (req, res, next) => {
  next(new HttpError(404, "API_NOT_FOUND", "ไม่พบ API ที่ร้องขอ"));
});

app.get(["/", "/login"], (req, res) => {
  const user = req.session.userId
    ? db.prepare("SELECT active FROM users WHERE id = ?").get(req.session.userId)
    : null;
  if (user && user.active) {
    res.redirect("/app");
    return;
  }
  res.setHeader("Cache-Control", "no-store");
  res.sendFile(path.join(APP_DIR, "login.html"));
});

app.get(["/app", "/index.html"], (req, res, next) => {
  const user = req.session.userId
    ? db.prepare("SELECT active FROM users WHERE id = ?").get(req.session.userId)
    : null;
  if (!user || !user.active) {
    if (req.session.userId) {
      req.session.destroy((error) => {
        if (error) return next(error);
        res.redirect("/login");
      });
      return;
    }
    res.redirect("/login");
    return;
  }
  res.setHeader("Cache-Control", "no-store");
  res.sendFile(path.join(APP_DIR, "index.html"));
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: { code: error.code, message: error.message, details: error.details || null } });
    return;
  }
  if (String(error.message).includes("UNIQUE constraint failed: users.username")) {
    res.status(409).json({ error: { code: "USERNAME_TAKEN", message: "ชื่อผู้ใช้นี้มีอยู่แล้ว" } });
    return;
  }
  console.error(error);
  res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "เกิดข้อผิดพลาดในระบบ กรุณาลองอีกครั้ง" } });
});

const server = app.listen(PORT, HOST, () => {
  console.log("Charoensup Wealth Manager is running at http://" + HOST + ":" + PORT);
  console.log("SQLite database: " + DB_PATH);
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
