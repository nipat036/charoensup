import calendar
import os
import secrets
from collections.abc import Mapping
from datetime import date, datetime, timedelta
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path
from typing import Any, Literal

import bcrypt
from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.exc import IntegrityError
from starlette.staticfiles import StaticFiles
from starlette.middleware.sessions import SessionMiddleware

from database import AppSession, get_db, initialize_database

BASE_DIR = Path(__file__).resolve().parent
FRONTEND_DIR = BASE_DIR.parent / "frontend"
SESSION_SECRET = os.getenv("SESSION_SECRET", "development-session-secret-change-me-123456789")
ROLES = ["admin", "sales", "accountant", "store"]
ROLE_LABELS = {
    "admin": "Admin / Owner",
    "manager": "Manager / Supervisor",
    "staff": "Staff / Cashier",
    "sales": "Sales / ฝ่ายขาย",
    "accountant": "Accountant / ฝ่ายบัญชี",
    "store": "Warehouse / คลังสินค้า - คนนับสต๊อก",
}


class ApiModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class LoginInput(ApiModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=256)


class CreateUserInput(ApiModel):
    username: str = Field(min_length=3, max_length=64, pattern=r"^[A-Za-z0-9._-]+$")
    displayName: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=12, max_length=256)
    role: Literal["admin", "sales", "accountant", "store"]


class SetActiveInput(ApiModel):
    active: bool


class ProductInput(ApiModel):
    name: str = Field(min_length=1, max_length=120)
    category: str = Field(min_length=1, max_length=80)
    unit: str = Field(min_length=1, max_length=30)
    price: Decimal = Field(ge=0)
    minimumStock: int = Field(ge=0)


class StockReceiveInput(ApiModel):
    productId: int = Field(gt=0)
    quantity: int = Field(gt=0)
    reference: str = Field(default="", max_length=120)


class StockAdjustInput(ApiModel):
    productId: int = Field(gt=0)
    newStock: int = Field(ge=0)
    reference: str = Field(default="", max_length=120)


class CustomerInput(ApiModel):
    name: str = Field(min_length=1, max_length=160)
    contactName: str = Field(default="", max_length=100)
    phone: str = Field(default="", max_length=40)
    email: str = Field(default="", max_length=120)
    address: str = Field(default="", max_length=500)
    taxId: str = Field(default="", max_length=20)
    type: Literal["retail", "wholesale", "company"] = "retail"


class QuoteItemInput(ApiModel):
    productId: int = Field(gt=0)
    quantity: int = Field(gt=0)
    unitPrice: Decimal = Field(ge=0)


class QuoteInput(ApiModel):
    customerId: int = Field(gt=0)
    issueDate: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    validUntil: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    vatMode: Literal["none", "included", "excluded"]
    note: str = Field(default="", max_length=1000)
    items: list[QuoteItemInput] = Field(min_length=1, max_length=100)


class QuoteStatusInput(ApiModel):
    status: Literal["approved", "cancelled"]


class ConvertQuoteInput(ApiModel):
    partial: bool = False
    dueDate: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")


class PaymentInput(ApiModel):
    amount: Decimal = Field(gt=0)
    paymentDate: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    method: Literal["cash", "transfer", "cheque", "other"]


class DeliveryConfirmInput(ApiModel):
    partial: bool = False


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str, details=None):
        self.status = status
        self.code = code
        self.message = message
        self.details = details


app = FastAPI(title="Charoensup Wealth Manager API", version="1.0.0")
app.add_middleware(
    SessionMiddleware,
    secret_key=SESSION_SECRET,
    session_cookie="charoensup.sid",
    max_age=8 * 60 * 60,
    same_site="strict",
    https_only=False,
)


@app.exception_handler(ApiError)
async def api_error_handler(_request: Request, exc: ApiError):
    payload = {"error": {"code": exc.code, "message": exc.message}}
    if exc.details is not None:
        payload["error"]["details"] = exc.details
    return JSONResponse(status_code=exc.status, content=payload)


@app.exception_handler(RequestValidationError)
async def request_validation_error_handler(_request: Request, exc: RequestValidationError):
    details = [
        {
            "field": ".".join(str(part) for part in error["loc"] if part not in ("body", "query", "path")),
            "message": error["msg"],
        }
        for error in exc.errors()
    ]
    return JSONResponse(
        status_code=400,
        content={
            "error": {
                "code": "VALIDATION_ERROR",
                "message": "กรุณาตรวจสอบข้อมูลที่กรอก",
                "details": details,
            }
        },
    )


def rows(connection: AppSession, sql: str, params=()):
    return [dict(result._mapping) for result in connection.execute(sql, params).fetchall()]


def row(connection: AppSession, sql: str, params=()):
    result = connection.execute(sql, params).fetchone()
    return dict(result._mapping) if result else None


def round_money(value: Decimal | float) -> float:
    return float(Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def calculate_vat(subtotal: float, mode: str):
    subtotal_decimal = Decimal(str(subtotal))
    if mode == "excluded":
        vat = subtotal_decimal * Decimal("0.07")
    elif mode == "included":
        vat = subtotal_decimal - subtotal_decimal / Decimal("1.07")
    else:
        vat = Decimal("0")
    vat_value = round_money(vat)
    total = subtotal if mode == "included" else round_money(subtotal_decimal + Decimal(str(vat_value)))
    return vat_value, round_money(total)


def document_number(connection: AppSession, table: str, column: str, prefix: str) -> str:
    allowed = {
        ("quotations", "quote_no"): "quotation",
        ("invoices", "invoice_no"): "invoice",
        ("deliveries", "delivery_no"): "delivery",
        ("payments", "receipt_no"): "payment",
    }
    if (table, column) not in allowed:
        raise ApiError(500, "INTERNAL_ERROR", "Invalid document sequence")
    value = connection.execute(f"SELECT {column} FROM {table}").fetchall()
    maximum = 0
    for item in value:
        suffix = item[0][-3:]
        if suffix.isdigit():
            maximum = max(maximum, int(suffix))
    year = datetime.now().year
    return f"{prefix}-{year}-{maximum + 1:03d}"


def user_view(user: Mapping[str, Any] | dict):
    data = dict(user)
    return {
        "id": data["id"],
        "username": data["username"],
        "displayName": data["display_name"],
        "role": data["role"],
        "roleLabel": ROLE_LABELS[data["role"]],
    }


def require_user(request: Request, db: AppSession = Depends(get_db)):
    user_id = request.session.get("userId")
    if not user_id:
        raise ApiError(401, "UNAUTHENTICATED", "กรุณาเข้าสู่ระบบ")
    user = row(db, "SELECT id, username, display_name, role, active FROM users WHERE id = ?", (user_id,))
    if not user or not user["active"]:
        request.session.clear()
        raise ApiError(401, "UNAUTHENTICATED", "บัญชีนี้ไม่สามารถเข้าใช้งานได้")
    return user


def require_role(*roles):
    def dependency(request: Request, user=Depends(require_user)):
        if user["role"] not in roles:
            raise ApiError(403, "FORBIDDEN", "บัญชีของคุณไม่มีสิทธิ์ทำรายการนี้")
        return user
    return dependency


def require_csrf(request: Request):
    x_csrf_token = request.headers.get("x-csrf-token")
    expected = request.session.get("csrfToken")
    if not x_csrf_token or not expected or not secrets.compare_digest(x_csrf_token, expected):
        raise ApiError(403, "CSRF_REJECTED", "คำขอหมดอายุ กรุณาโหลดหน้าใหม่แล้วลองอีกครั้ง")
    origin = request.headers.get("origin")
    if origin:
        from urllib.parse import urlparse
        origin_host = urlparse(origin).netloc
        if origin_host and origin_host != request.headers.get("host"):
            raise ApiError(403, "ORIGIN_REJECTED", "ไม่อนุญาตคำขอจากแหล่งที่มานี้")


@app.on_event("startup")
def startup():
    initialize_database()


@app.get("/health")
def health_check():
    return {"status": "ok"}


@app.get("/api/auth/me")
def auth_me(request: Request, db: AppSession = Depends(get_db)):
    if not request.session.get("csrfToken"):
        request.session["csrfToken"] = secrets.token_hex(32)
    user_id = request.session.get("userId")
    user = row(db, "SELECT id, username, display_name, role, active FROM users WHERE id = ?", (user_id,)) if user_id else None
    authenticated = bool(user and user["active"])
    return {"authenticated": authenticated, "user": user_view(user) if authenticated else None, "csrfToken": request.session["csrfToken"]}


@app.post("/api/auth/login")
def login(input: LoginInput, request: Request, db: AppSession = Depends(get_db)):
    require_csrf(request)
    user = row(db, "SELECT * FROM users WHERE LOWER(username) = LOWER(?) AND active = 1", (input.username.strip(),))
    if not user:
        raise ApiError(401, "INVALID_CREDENTIALS", "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง")
    try:
        valid = bcrypt.checkpw(input.password.encode(), user["password_hash"].encode())
    except ValueError:
        valid = False
    if not valid:
        raise ApiError(401, "INVALID_CREDENTIALS", "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง")
    request.session.clear()
    request.session["userId"] = user["id"]
    request.session["csrfToken"] = secrets.token_hex(32)
    return {"user": user_view(user), "csrfToken": request.session["csrfToken"]}


@app.post("/api/auth/logout")
def logout(request: Request, user=Depends(require_role("admin", "manager", "staff", "sales", "accountant", "store"))):
    require_csrf(request)
    request.session.clear()
    return {"ok": True}


@app.get("/api/auth/users")
def list_users(db: AppSession = Depends(get_db), _user=Depends(require_role("admin"))):
    users = rows(db, "SELECT id, username, display_name, role, active, created_at FROM users ORDER BY id")
    return [{**user_view(user), "active": bool(user["active"]), "createdAt": user["created_at"]} for user in users]


@app.post("/api/auth/users", status_code=201)
def create_user(input: CreateUserInput, request: Request, db: AppSession = Depends(get_db), _user=Depends(require_role("admin"))):
    require_csrf(request)
    password_hash = bcrypt.hashpw(input.password.encode(), bcrypt.gensalt(rounds=12)).decode()
    try:
        cursor = db.execute(
            "INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)",
            (input.username.strip(), input.displayName.strip(), password_hash, input.role),
        )
        db.commit()
    except IntegrityError:
        raise ApiError(409, "USERNAME_TAKEN", "ชื่อผู้ใช้นี้มีอยู่แล้ว")
    user = row(db, "SELECT * FROM users WHERE id = ?", (cursor.lastrowid,))
    return user_view(user)


@app.patch("/api/auth/users/{user_id}/active")
def set_user_active(user_id: int, input: SetActiveInput, request: Request, db: AppSession = Depends(get_db), current_user=Depends(require_role("admin"))):
    require_csrf(request)
    if user_id == current_user["id"] and not input.active:
        raise ApiError(400, "CANNOT_DISABLE_SELF", "ไม่สามารถปิดใช้งานบัญชีที่กำลังเข้าสู่ระบบ")
    cursor = db.execute("UPDATE users SET active = ? WHERE id = ?", (1 if input.active else 0, user_id))
    db.commit()
    if not cursor.rowcount:
        raise ApiError(404, "NOT_FOUND", "ไม่พบผู้ใช้")
    return {"ok": True}


def check_api_role(request: Request, user=Depends(require_user)):
    role = user["role"]
    path = request.url.path
    method = request.method
    allowed = {
        "sales": [
            ("GET", "/api/dashboard"), ("GET", "/api/quotes"), ("GET", "/api/customers"),
            ("GET", "/api/products"), ("GET", "/api/categories"), ("POST", "/api/quotes"),
            ("POST", "/api/customers"), ("PUT", "/api/customers"),
            ("GET", "/api/invoices"), ("GET", "/api/deliveries"), ("GET", "/api/reports/sales"),
            ("GET", "/api/stock/as-of"), ("GET", "/api/stock/movements"),
        ],
        "store": [
            ("GET", "/api/dashboard"), ("GET", "/api/products"), ("GET", "/api/categories"),
            ("GET", "/api/stock/movements"), ("GET", "/api/stock/as-of"),
            ("POST", "/api/stock/receive"), ("POST", "/api/stock/adjust"),
            ("GET", "/api/reports/stock-monthly"),
            ("GET", "/api/deliveries"),
        ],
        "accountant": [
            ("GET", "/api/dashboard"), ("GET", "/api/quotes"), ("GET", "/api/customers"),
            ("GET", "/api/products"), ("GET", "/api/categories"),
            ("GET", "/api/invoices"), ("GET", "/api/deliveries"),
            ("GET", "/api/accounting/payments"), ("GET", "/api/accounting/customer-balances"),
            ("GET", "/api/reports/sales"), ("GET", "/api/stock/as-of"), ("GET", "/api/stock/movements"),
            ("GET", "/api/reports/stock-monthly"),
        ],
        "staff": [
            ("GET", "/api/dashboard"), ("GET", "/api/quotes"), ("GET", "/api/customers"),
            ("GET", "/api/products"), ("GET", "/api/categories"),
            ("GET", "/api/invoices"), ("GET", "/api/deliveries"),
        ],
    }
    if role not in allowed:
        return user
    exact = {(m, p) for m, p in allowed[role]}
    matched = (method, path) in exact
    if role == "accountant":
        matched = matched or (
            method == "PATCH" and path.startswith("/api/quotes/") and path.endswith("/status")
        ) or (
            method == "POST" and path.startswith("/api/quotes/") and path.endswith("/convert")
        ) or (
            method == "POST" and path.startswith("/api/invoices/") and path.endswith("/payments")
        ) or (
            method == "GET" and path.startswith("/api/invoices/") and path.endswith("/payments")
        )
        matched = matched or (
            method == "GET" and (
                path.startswith("/api/quotes/")
                or path.startswith("/api/invoices/")
                or path.startswith("/api/deliveries/")
            )
        )
    if role == "sales":
        matched = matched or (method == "GET" and path.startswith("/api/invoices/") and path.endswith("/payments"))
        matched = matched or (
            method == "GET" and (
                path.startswith("/api/quotes/")
                or path.startswith("/api/invoices/")
                or path.startswith("/api/deliveries/")
            )
        )
        matched = matched or (
            method == "PUT" and path.startswith("/api/customers/")
        )
    if role == "store":
        matched = matched or (
            method == "GET" and path.startswith("/api/deliveries/")
        )
    if role == "staff":
        matched = matched or (
            method == "GET" and (
                path.startswith("/api/quotes/")
                or path.startswith("/api/invoices/")
                or path.startswith("/api/deliveries/")
            )
        )
    if not matched:
        raise ApiError(403, "FORBIDDEN", "บัญชีของคุณไม่มีสิทธิ์เข้าถึงข้อมูลนี้")
    return user


@app.get("/api/products")
def list_products(db: AppSession = Depends(get_db), _user=Depends(check_api_role)):
    return rows(db, "SELECT id, name, category, unit, price, stock, minimum_stock AS minimumStock FROM products WHERE active = 1 ORDER BY name")


@app.post("/api/products", status_code=201)
def create_product(input: ProductInput, request: Request, db: AppSession = Depends(get_db), _user=Depends(require_role("admin"))):
    require_csrf(request)
    cursor = db.execute(
        "INSERT INTO products (name, category, unit, price, minimum_stock) VALUES (?, ?, ?, ?, ?)",
        (input.name.strip(), input.category.strip(), input.unit.strip(), float(input.price), input.minimumStock),
    )
    db.commit()
    return row(db, "SELECT id, name, category, unit, price, stock, minimum_stock AS minimumStock FROM products WHERE id = ?", (cursor.lastrowid,))


@app.put("/api/products/{product_id}")
def update_product(product_id: int, input: ProductInput, request: Request, db: AppSession = Depends(get_db), _user=Depends(require_role("admin"))):
    require_csrf(request)
    cursor = db.execute(
        "UPDATE products SET name=?, category=?, unit=?, price=?, minimum_stock=? WHERE id=? AND active=1",
        (input.name.strip(), input.category.strip(), input.unit.strip(), float(input.price), input.minimumStock, product_id),
    )
    db.commit()
    if not cursor.rowcount:
        raise ApiError(404, "NOT_FOUND", "ไม่พบสินค้า")
    return row(db, "SELECT id, name, category, unit, price, stock, minimum_stock AS minimumStock FROM products WHERE id = ?", (product_id,))


@app.delete("/api/products/{product_id}")
def delete_product(product_id: int, request: Request, db: AppSession = Depends(get_db), _user=Depends(require_role("admin"))):
    require_csrf(request)
    product = row(db, "SELECT id,stock FROM products WHERE id=? AND active=1", (product_id,))
    if not product:
        raise ApiError(404, "NOT_FOUND", "ไม่พบสินค้า")
    references = row(db, """
        SELECT
          (SELECT COUNT(*) FROM quotation_items WHERE product_id=?) AS quotationItems,
          (SELECT COUNT(*) FROM invoice_items WHERE product_id=?) AS invoiceItems,
          (SELECT COUNT(*) FROM stock_movements WHERE product_id=?) AS stockMovements
    """, (product_id, product_id, product_id))
    if any(references[key] for key in ("quotationItems", "invoiceItems", "stockMovements")):
        raise ApiError(409, "PRODUCT_IN_USE", "ลบสินค้าไม่ได้เนื่องจากมีประวัติเอกสารหรือสต็อก กรุณาใช้ปิดใช้งานแทน")
    if product["stock"]:
        raise ApiError(409, "PRODUCT_HAS_STOCK", "ลบสินค้าไม่ได้เนื่องจากยังมีสินค้าคงเหลือ กรุณาใช้ปิดใช้งานแทน")
    try:
        cursor = db.execute("DELETE FROM products WHERE id=? AND active=1", (product_id,))
        db.commit()
    except IntegrityError:
        db.rollback()
        raise ApiError(409, "PRODUCT_IN_USE", "ลบสินค้าไม่ได้เนื่องจากมีประวัติเอกสารหรือสต็อก กรุณาใช้ปิดใช้งานแทน") from None
    if not cursor.rowcount:
        raise ApiError(404, "NOT_FOUND", "ไม่พบสินค้า")
    return {"ok": True}


@app.post("/api/products/{product_id}/deactivate")
def deactivate_product(product_id: int, request: Request, db: AppSession = Depends(get_db), _user=Depends(require_role("admin"))):
    require_csrf(request)
    cursor = db.execute("UPDATE products SET active=0 WHERE id=? AND active=1", (product_id,))
    db.commit()
    if not cursor.rowcount:
        raise ApiError(404, "NOT_FOUND", "ไม่พบสินค้า")
    return {"ok": True}


@app.get("/api/categories")
def categories(db: AppSession = Depends(get_db), _user=Depends(check_api_role)):
    return rows(db, "SELECT DISTINCT category AS name FROM products WHERE active = 1 ORDER BY category")


def save_stock_movement(db: AppSession, product_id: int, delta: int, movement_type: str, reference: str, user_id: int):
    cursor = db.execute(
        "UPDATE products SET stock=stock+? WHERE id=? AND active=1 AND stock+? >= 0",
        (delta, product_id, delta),
    )
    if not cursor.rowcount:
        product = row(db, "SELECT name, stock FROM products WHERE id=? AND active=1", (product_id,))
        if not product:
            raise ApiError(404, "PRODUCT_NOT_FOUND", "ไม่พบสินค้า")
        raise ApiError(409, "INSUFFICIENT_STOCK", "จำนวนคงเหลือไม่เพียงพอ", {"product": product["name"], "available": product["stock"]})
    db.execute(
        "INSERT INTO stock_movements (product_id, movement_type, quantity_delta, reference, user_id) VALUES (?, ?, ?, ?, ?)",
        (product_id, movement_type, delta, reference, user_id),
    )


@app.post("/api/stock/receive")
def receive_stock(input: StockReceiveInput, request: Request, db: AppSession = Depends(get_db), user=Depends(require_role("admin", "manager", "store"))):
    require_csrf(request)
    try:
        save_stock_movement(db, input.productId, input.quantity, "in", input.reference or "รับสินค้าเข้าคลัง", user["id"])
        db.commit()
    except ApiError:
        db.rollback()
        raise
    return {"ok": True}


@app.post("/api/stock/adjust")
def adjust_stock(input: StockAdjustInput, request: Request, db: AppSession = Depends(get_db), user=Depends(require_role("admin", "manager", "store"))):
    require_csrf(request)
    product = row(db, "SELECT stock FROM products WHERE id=? AND active=1", (input.productId,))
    if not product:
        raise ApiError(404, "PRODUCT_NOT_FOUND", "ไม่พบสินค้า")
    delta = input.newStock - product["stock"]
    if delta:
        save_stock_movement(db, input.productId, delta, "adjust", input.reference or "ปรับยอดสต็อก", user["id"])
    db.commit()
    return {"ok": True}


@app.get("/api/stock/movements")
def stock_movements(db: AppSession = Depends(get_db), _user=Depends(require_role("admin", "manager", "store", "accountant", "sales"))):
    limit = 3 if _user["role"] == "sales" else 100
    return rows(db, """
        SELECT m.id, m.movement_type AS type, m.quantity_delta AS quantityDelta, m.reference,
          m.created_at AS createdAt, p.name AS productName, p.unit, u.display_name AS userName
        FROM stock_movements m JOIN products p ON p.id=m.product_id
        LEFT JOIN users u ON u.id=m.user_id
        ORDER BY m.id DESC LIMIT ?
    """, (limit,))


@app.get("/api/stock/as-of")
def stock_as_of(date: str, db: AppSession = Depends(get_db), _user=Depends(require_role("admin", "manager", "store", "accountant", "sales"))):
    if len(date) != 10:
        raise ApiError(400, "VALIDATION_ERROR", "กรุณาตรวจสอบข้อมูลที่กรอก")
    try:
        datetime.strptime(date, "%Y-%m-%d")
    except ValueError:
        raise ApiError(400, "VALIDATION_ERROR", "กรุณาตรวจสอบข้อมูลที่กรอก")
    return rows(db, """
        SELECT p.id, p.name, p.category, p.unit, p.minimum_stock AS minimumStock, p.price,
          p.stock-COALESCE(SUM(CASE WHEN date(m.created_at)>date(?) THEN m.quantity_delta ELSE 0 END),0) AS stock
        FROM products p LEFT JOIN stock_movements m ON m.product_id=p.id
        WHERE p.active=1 GROUP BY p.id ORDER BY p.name
    """, (date,))


@app.get("/api/reports/stock-monthly")
def stock_monthly(month: str, db: AppSession = Depends(get_db), _user=Depends(require_role("admin", "manager", "accountant", "store"))):
    try:
        month_start = datetime.strptime(month, "%Y-%m").date().replace(day=1)
    except ValueError:
        raise ApiError(400, "VALIDATION_ERROR", "กรุณาเลือกเดือนในรูปแบบ YYYY-MM")
    if month_start.strftime("%Y-%m") != month:
        raise ApiError(400, "VALIDATION_ERROR", "กรุณาเลือกเดือนในรูปแบบ YYYY-MM")
    if month_start > date.today().replace(day=1):
        raise ApiError(400, "VALIDATION_ERROR", "ไม่สามารถดูรายงานของเดือนในอนาคตได้")
    month_end = month_start.replace(day=calendar.monthrange(month_start.year, month_start.month)[1])
    return rows(db, """
        SELECT p.name AS productName,p.unit,p.stock AS currentStock,
          COALESCE(SUM(CASE WHEN m.movement_type='in'
            AND date(m.created_at) BETWEEN date(?) AND date(?) THEN m.quantity_delta ELSE 0 END),0) AS imported,
          COALESCE(SUM(CASE WHEN m.movement_type='out'
            AND date(m.created_at) BETWEEN date(?) AND date(?) THEN -m.quantity_delta ELSE 0 END),0) AS outgoing,
          p.stock-COALESCE(SUM(CASE WHEN date(m.created_at)>date(?) THEN m.quantity_delta ELSE 0 END),0) AS monthEndStock
        FROM products p LEFT JOIN stock_movements m ON m.product_id=p.id
        WHERE p.active=1
        GROUP BY p.id,p.name,p.unit,p.stock
        ORDER BY p.name
    """, (month_start.isoformat(), month_end.isoformat(), month_start.isoformat(), month_end.isoformat(), month_end.isoformat()))


@app.get("/api/customers")
def list_customers(db: AppSession = Depends(get_db), _user=Depends(check_api_role)):
    return rows(db, """
        SELECT c.id,c.name,c.contact_name AS contactName,c.phone,c.email,c.address,
          c.tax_id AS taxId,c.customer_type AS type,c.active,
          COALESCE(SUM(i.total-COALESCE(paid.amount,0)),0) AS balance
        FROM customers c
        LEFT JOIN invoices i ON i.customer_id=c.id AND i.status!='paid'
        LEFT JOIN (SELECT invoice_id,SUM(amount) AS amount FROM payments GROUP BY invoice_id) paid ON paid.invoice_id=i.id
        WHERE c.active=1 GROUP BY c.id ORDER BY c.name
    """)


@app.post("/api/customers", status_code=201)
def create_customer(input: CustomerInput, request: Request, db: AppSession = Depends(get_db), _user=Depends(require_role("admin", "manager", "sales"))):
    require_csrf(request)
    cursor = db.execute("""
        INSERT INTO customers (name,contact_name,phone,email,address,tax_id,customer_type)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (input.name.strip(), input.contactName.strip(), input.phone.strip(), input.email.strip(), input.address.strip(), input.taxId.strip(), input.type))
    db.commit()
    return row(db, "SELECT id,name,contact_name AS contactName,phone,email,address,tax_id AS taxId,customer_type AS type FROM customers WHERE id=?", (cursor.lastrowid,))


@app.put("/api/customers/{customer_id}")
def update_customer(customer_id: int, input: CustomerInput, request: Request, db: AppSession = Depends(get_db), _user=Depends(require_role("admin", "manager", "sales"))):
    require_csrf(request)
    cursor = db.execute("""
        UPDATE customers SET name=?,contact_name=?,phone=?,email=?,address=?,tax_id=?,customer_type=?
        WHERE id=? AND active=1
    """, (input.name.strip(), input.contactName.strip(), input.phone.strip(), input.email.strip(), input.address.strip(), input.taxId.strip(), input.type, customer_id))
    db.commit()
    if not cursor.rowcount:
        raise ApiError(404, "NOT_FOUND", "ไม่พบลูกค้า")
    return {"ok": True}


@app.delete("/api/customers/{customer_id}")
def delete_customer(customer_id: int, request: Request, db: AppSession = Depends(get_db), _user=Depends(require_role("admin"))):
    require_csrf(request)
    cursor = db.execute("UPDATE customers SET active=0 WHERE id=? AND active=1", (customer_id,))
    db.commit()
    if not cursor.rowcount:
        raise ApiError(404, "NOT_FOUND", "ไม่พบลูกค้า")
    return {"ok": True}


@app.get("/api/quotes")
def list_quotes(db: AppSession = Depends(get_db), _user=Depends(check_api_role)):
    return rows(db, """
        SELECT q.id,q.quote_no AS quoteNo,q.customer_id AS customerId,c.name AS customerName,
          q.issue_date AS issueDate,q.valid_until AS validUntil,q.subtotal,q.vat_mode AS vatMode,
          q.vat,q.total,q.status,q.note
        FROM quotations q JOIN customers c ON c.id=q.customer_id ORDER BY q.id DESC
    """)


@app.get("/api/quotes/{quote_id}")
def get_quote(quote_id: int, db: AppSession = Depends(get_db), _user=Depends(check_api_role)):
    quote = row(db, """
        SELECT q.*,c.name AS customerName,c.contact_name AS contactName,c.phone,c.email,c.address,c.tax_id AS taxId
        FROM quotations q JOIN customers c ON c.id=q.customer_id
        WHERE q.id=?
    """, (quote_id,))
    if not quote:
        raise ApiError(404, "QUOTE_NOT_FOUND", "ไม่พบใบเสนอราคา")
    items = rows(db, """
        SELECT product_name AS productName,unit,quantity,unit_price AS unitPrice,line_total AS lineTotal
        FROM quotation_items WHERE quotation_id=? ORDER BY id
    """, (quote_id,))
    return {
        "id": quote["id"], "quoteNo": quote["quote_no"], "customerName": quote["customerName"],
        "contactName": quote["contactName"], "phone": quote["phone"], "email": quote["email"],
        "address": quote["address"], "taxId": quote["taxId"], "issueDate": quote["issue_date"],
        "validUntil": quote["valid_until"], "subtotal": quote["subtotal"], "vatMode": quote["vat_mode"],
        "vat": quote["vat"], "total": quote["total"], "status": quote["status"], "note": quote["note"],
        "items": items,
    }


@app.post("/api/quotes", status_code=201)
def create_quote(input: QuoteInput, request: Request, db: AppSession = Depends(get_db), user=Depends(check_api_role)):
    require_csrf(request)
    customer = row(db, "SELECT id FROM customers WHERE id=? AND active=1", (input.customerId,))
    if not customer:
        raise ApiError(404, "CUSTOMER_NOT_FOUND", "ไม่พบลูกค้า")
    try:
        items = []
        for item in input.items:
            product = row(db, "SELECT id,name,unit,price FROM products WHERE id=? AND active=1", (item.productId,))
            if not product:
                raise ApiError(404, "PRODUCT_NOT_FOUND", "ไม่พบสินค้าในรายการ")
            line_total = round_money(Decimal(str(item.quantity)) * item.unitPrice)
            items.append({"product": product, "quantity": item.quantity, "unitPrice": float(item.unitPrice), "lineTotal": line_total})
        subtotal = round_money(sum(Decimal(str(item["lineTotal"])) for item in items))
        vat, total = calculate_vat(subtotal, input.vatMode)
        quote_no = document_number(db, "quotations", "quote_no", "QT")
        cursor = db.execute("""
            INSERT INTO quotations (quote_no,customer_id,created_by,issue_date,valid_until,subtotal,vat_mode,vat,total,note)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (quote_no, input.customerId, user["id"], input.issueDate, input.validUntil, subtotal, input.vatMode, vat, total, input.note))
        quote_id = cursor.lastrowid
        for item in items:
            db.execute("""
                INSERT INTO quotation_items (quotation_id,product_id,product_name,unit,quantity,unit_price,line_total)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            """, (quote_id, item["product"]["id"], item["product"]["name"], item["product"]["unit"], item["quantity"], item["unitPrice"], item["lineTotal"]))
        db.commit()
    except ApiError:
        db.rollback()
        raise
    return row(db, """
        SELECT q.id,q.quote_no AS quoteNo,q.customer_id AS customerId,c.name AS customerName,
          q.issue_date AS issueDate,q.valid_until AS validUntil,q.subtotal,q.vat_mode AS vatMode,
          q.vat,q.total,q.status
        FROM quotations q JOIN customers c ON c.id=q.customer_id WHERE q.id=?
    """, (quote_id,))


@app.patch("/api/quotes/{quote_id}/status")
def update_quote_status(quote_id: int, input: QuoteStatusInput, request: Request, db: AppSession = Depends(get_db), _user=Depends(require_role("admin", "manager", "accountant"))):
    require_csrf(request)
    cursor = db.execute("UPDATE quotations SET status=? WHERE id=? AND status='draft'", (input.status, quote_id))
    db.commit()
    if not cursor.rowcount:
        raise ApiError(409, "QUOTE_STATUS_CONFLICT", "ใบเสนอราคาไม่อยู่ในสถานะที่แก้ไขได้")
    return {"ok": True}


@app.post("/api/quotes/{quote_id}/convert", status_code=201)
def convert_quote(quote_id: int, input: ConvertQuoteInput, request: Request, db: AppSession = Depends(get_db), user=Depends(require_role("admin", "manager", "accountant"))):
    require_csrf(request)
    try:
        quote = row(db, "SELECT * FROM quotations WHERE id=?", (quote_id,))
        if not quote or quote["status"] == "cancelled":
            raise ApiError(404, "QUOTE_NOT_FOUND", "ไม่พบใบเสนอราคา")
        if quote["status"] == "converted":
            raise ApiError(409, "QUOTE_ALREADY_CONVERTED", "ใบเสนอราคานี้ถูกแปลงแล้ว")
        items = rows(db, """
            SELECT qi.*,p.stock FROM quotation_items qi JOIN products p ON p.id=qi.product_id
            WHERE qi.quotation_id=?
        """, (quote_id,))
        insufficient = [
            {"productId": item["product_id"], "productName": item["product_name"], "requested": item["quantity"],
             "available": item["stock"], "unit": item["unit"]}
            for item in items if item["stock"] < item["quantity"]
        ]
        if insufficient and not input.partial:
            raise ApiError(409, "INSUFFICIENT_STOCK", "สต็อกสินค้าไม่เพียงพอ", {"items": insufficient})
        prepared = [{"item": item, "shipped": min(item["quantity"], item["stock"]) if input.partial else item["quantity"]} for item in items]
        subtotal = round_money(sum(Decimal(str(prepared_item["shipped"])) * Decimal(str(prepared_item["item"]["unit_price"])) for prepared_item in prepared))
        if subtotal <= 0:
            raise ApiError(409, "NO_AVAILABLE_ITEMS", "ไม่มีสินค้าในสต็อกที่พร้อมจัดส่ง")
        vat, total = calculate_vat(subtotal, quote["vat_mode"])
        invoice_no = document_number(db, "invoices", "invoice_no", "INV")
        due_date = input.dueDate or quote["issue_date"]
        cursor = db.execute("""
            INSERT INTO invoices (invoice_no,quotation_id,customer_id,created_by,issue_date,due_date,subtotal,vat_mode,vat,total)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (invoice_no, quote_id, quote["customer_id"], user["id"], quote["issue_date"], due_date, subtotal, quote["vat_mode"], vat, total))
        invoice_id = cursor.lastrowid
        delivery_no = document_number(db, "deliveries", "delivery_no", "DO")
        delivery_status = "partial" if insufficient else "pending"
        delivery_cursor = db.execute(
            "INSERT INTO deliveries (delivery_no,invoice_id,status) VALUES (?, ?, ?)",
            (delivery_no, invoice_id, delivery_status),
        )
        for prepared_item in prepared:
            item = prepared_item["item"]
            shipped = prepared_item["shipped"]
            db.execute("""
                INSERT INTO invoice_items (invoice_id,product_id,product_name,unit,quantity,quantity_shipped,quantity_remaining,unit_price,line_total)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (invoice_id, item["product_id"], item["product_name"], item["unit"], item["quantity"], shipped,
                  item["quantity"] - shipped, item["unit_price"], round_money(Decimal(str(shipped)) * Decimal(str(item["unit_price"])))))
            if shipped:
                db.execute("UPDATE products SET stock=stock-? WHERE id=? AND stock>=?", (shipped, item["product_id"], shipped))
                db.execute(
                    "INSERT INTO stock_movements (product_id,movement_type,quantity_delta,reference,user_id) VALUES (?, 'out', ?, ?, ?)",
                    (item["product_id"], -shipped, invoice_no, user["id"]),
                )
        db.execute("UPDATE quotations SET status='converted' WHERE id=?", (quote_id,))
        db.commit()
    except ApiError:
        db.rollback()
        raise
    return {
        "invoiceId": invoice_id, "invoiceNo": invoice_no,
        "deliveryId": delivery_cursor.lastrowid, "deliveryNo": delivery_no,
        "partial": bool(insufficient), "missingItems": insufficient,
    }


@app.get("/api/invoices")
def list_invoices(db: AppSession = Depends(get_db), _user=Depends(check_api_role)):
    return rows(db, """
        SELECT i.id,i.invoice_no AS invoiceNo,i.quotation_id AS quotationId,i.customer_id AS customerId,
          c.name AS customerName,i.issue_date AS issueDate,i.due_date AS dueDate,i.subtotal,
          i.vat_mode AS vatMode,i.vat,i.total,i.status,
          COALESCE(SUM(p.amount),0) AS paid,
          CASE WHEN i.total-COALESCE(SUM(p.amount),0)>0
            THEN i.total-COALESCE(SUM(p.amount),0) ELSE 0 END AS balance
        FROM invoices i JOIN customers c ON c.id=i.customer_id
        LEFT JOIN payments p ON p.invoice_id=i.id
        GROUP BY i.id,c.name ORDER BY i.id DESC
    """)


@app.get("/api/invoices/{invoice_id}")
def get_invoice(invoice_id: int, db: AppSession = Depends(get_db), _user=Depends(check_api_role)):
    invoice = row(db, """
        SELECT i.*,c.name AS customerName,c.contact_name AS contactName,c.phone,c.email,c.address,c.tax_id AS taxId
        FROM invoices i JOIN customers c ON c.id=i.customer_id
        WHERE i.id=?
    """, (invoice_id,))
    if not invoice:
        raise ApiError(404, "INVOICE_NOT_FOUND", "ไม่พบใบแจ้งหนี้")
    items = rows(db, """
        SELECT product_name AS productName,unit,quantity,quantity_shipped AS quantityShipped,
          quantity_remaining AS quantityRemaining,unit_price AS unitPrice,line_total AS lineTotal
        FROM invoice_items WHERE invoice_id=? ORDER BY id
    """, (invoice_id,))
    payments = rows(db, """
        SELECT receipt_no AS receiptNo,amount,payment_date AS paymentDate,method
        FROM payments WHERE invoice_id=? ORDER BY id
    """, (invoice_id,))
    paid = round_money(sum(Decimal(str(payment["amount"])) for payment in payments))
    return {
        "id": invoice["id"], "invoiceNo": invoice["invoice_no"], "customerName": invoice["customerName"],
        "contactName": invoice["contactName"], "phone": invoice["phone"], "email": invoice["email"],
        "address": invoice["address"], "taxId": invoice["taxId"], "issueDate": invoice["issue_date"],
        "dueDate": invoice["due_date"], "subtotal": invoice["subtotal"], "vatMode": invoice["vat_mode"],
        "vat": invoice["vat"], "total": invoice["total"], "status": invoice["status"],
        "paid": paid, "balance": round_money(Decimal(str(invoice["total"])) - Decimal(str(paid))),
        "items": items, "payments": payments,
    }


@app.get("/api/invoices/{invoice_id}/payments")
def list_payments(invoice_id: int, db: AppSession = Depends(get_db), _user=Depends(check_api_role)):
    invoice = row(db, "SELECT id FROM invoices WHERE id=?", (invoice_id,))
    if not invoice:
        raise ApiError(404, "INVOICE_NOT_FOUND", "ไม่พบใบแจ้งหนี้")
    return rows(db, """
        SELECT receipt_no AS receiptNo,amount,payment_date AS paymentDate,method
        FROM payments WHERE invoice_id=? ORDER BY id
    """, (invoice_id,))


@app.post("/api/invoices/{invoice_id}/payments", status_code=201)
def add_payment(invoice_id: int, input: PaymentInput, request: Request, db: AppSession = Depends(get_db), user=Depends(require_role("admin", "manager", "staff", "accountant"))):
    require_csrf(request)
    invoice = row(db, "SELECT * FROM invoices WHERE id=?", (invoice_id,))
    if not invoice:
        raise ApiError(404, "INVOICE_NOT_FOUND", "ไม่พบใบแจ้งหนี้")
    paid_row = row(db, "SELECT COALESCE(SUM(amount),0) AS amount FROM payments WHERE invoice_id=?", (invoice_id,))
    paid = float(paid_row["amount"])
    amount = round_money(input.amount)
    balance = round_money(Decimal(str(invoice["total"])) - Decimal(str(paid)))
    if amount > balance + 0.001:
        raise ApiError(409, "PAYMENT_EXCEEDS_BALANCE", "ยอดรับชำระเกินยอดคงค้าง", {"balance": balance})
    receipt_no = document_number(db, "payments", "receipt_no", "RC")
    db.execute(
        "INSERT INTO payments (receipt_no,invoice_id,amount,payment_date,method,created_by) VALUES (?, ?, ?, ?, ?, ?)",
        (receipt_no, invoice_id, amount, input.paymentDate, input.method, user["id"]),
    )
    paid_after = paid + amount
    status = "paid" if paid_after >= invoice["total"] - 0.001 else "partial"
    db.execute("UPDATE invoices SET status=? WHERE id=?", (status, invoice_id))
    db.commit()
    return {"receiptNo": receipt_no, "status": status, "balance": round_money(invoice["total"] - paid_after)}


@app.get("/api/accounting/payments")
def accounting_payments(db: AppSession = Depends(get_db), _user=Depends(require_role("admin", "manager", "accountant"))):
    return rows(db, """
        SELECT p.id,p.receipt_no AS receiptNo,i.id AS invoiceId,i.invoice_no AS invoiceNo,c.name AS customerName,
          p.payment_date AS paymentDate,p.method,p.amount
        FROM payments p JOIN invoices i ON i.id=p.invoice_id
        JOIN customers c ON c.id=i.customer_id
        ORDER BY p.payment_date DESC,p.id DESC LIMIT 500
    """)


@app.get("/api/accounting/customer-balances")
def customer_balances(db: AppSession = Depends(get_db), _user=Depends(require_role("admin", "manager", "accountant"))):
    return rows(db, """
        SELECT c.id,c.name,COUNT(b.invoice_id) AS outstandingInvoices,COALESCE(SUM(b.balance),0) AS balance
        FROM customers c
        LEFT JOIN (
          SELECT i.id AS invoice_id,i.customer_id,
            CASE WHEN i.total-COALESCE(SUM(p.amount),0)>0
              THEN i.total-COALESCE(SUM(p.amount),0) ELSE 0 END AS balance
          FROM invoices i LEFT JOIN payments p ON p.invoice_id=i.id
          GROUP BY i.id
        ) b ON b.customer_id=c.id AND b.balance>0
        WHERE c.active=1 GROUP BY c.id HAVING balance>0
        ORDER BY balance DESC,c.name
    """)


@app.get("/api/deliveries")
def list_deliveries(db: AppSession = Depends(get_db), _user=Depends(check_api_role)):
    return rows(db, """
        SELECT d.id,d.delivery_no AS deliveryNo,d.invoice_id AS invoiceId,i.invoice_no AS invoiceNo,
          c.name AS customerName,d.status,d.created_at AS createdAt,
          SUM(CASE WHEN ii.quantity_remaining>0 THEN 1 ELSE 0 END) AS pendingItems
        FROM deliveries d JOIN invoices i ON i.id=d.invoice_id
        JOIN customers c ON c.id=i.customer_id
        LEFT JOIN invoice_items ii ON ii.invoice_id=i.id
        GROUP BY d.id,d.delivery_no,d.invoice_id,i.invoice_no,c.name,d.status,d.created_at
    """)


@app.get("/api/deliveries/{delivery_id}")
def get_delivery(delivery_id: int, db: AppSession = Depends(get_db), _user=Depends(check_api_role)):
    delivery = row(db, """
        SELECT d.*,i.invoice_no AS invoiceNo,i.issue_date AS issueDate,i.due_date AS dueDate,
          c.name AS customerName,c.contact_name AS contactName,c.phone,c.email,c.address,c.tax_id AS taxId
        FROM deliveries d JOIN invoices i ON i.id=d.invoice_id
        JOIN customers c ON c.id=i.customer_id
        WHERE d.id=?
    """, (delivery_id,))
    if not delivery:
        raise ApiError(404, "DELIVERY_NOT_FOUND", "ไม่พบใบส่งสินค้า")
    items = rows(db, """
        SELECT product_name AS productName,unit,quantity,quantity_shipped AS quantityShipped,
          quantity_remaining AS quantityRemaining,unit_price AS unitPrice,line_total AS lineTotal
        FROM invoice_items WHERE invoice_id=? ORDER BY id
    """, (delivery["invoice_id"],))
    return {
        "id": delivery["id"], "deliveryNo": delivery["delivery_no"], "invoiceNo": delivery["invoiceNo"],
        "customerName": delivery["customerName"], "contactName": delivery["contactName"], "phone": delivery["phone"],
        "email": delivery["email"], "address": delivery["address"], "taxId": delivery["taxId"],
        "issueDate": delivery["issueDate"], "dueDate": delivery["dueDate"], "status": delivery["status"],
        "confirmedAt": delivery["confirmed_at"], "createdAt": delivery["created_at"], "items": items,
    }


@app.post("/api/deliveries/{delivery_id}/confirm")
def confirm_delivery(delivery_id: int, input: DeliveryConfirmInput, request: Request, db: AppSession = Depends(get_db), user=Depends(require_role("admin", "store"))):
    require_csrf(request)
    try:
        delivery = row(db, "SELECT * FROM deliveries WHERE id=?", (delivery_id,))
        if not delivery or delivery["status"] == "delivered":
            raise ApiError(404, "DELIVERY_NOT_FOUND", "ไม่พบรายการที่รอยืนยันจัดส่ง")
        items = rows(db, """
            SELECT ii.*,p.stock,p.unit AS product_unit
            FROM invoice_items ii JOIN products p ON p.id=ii.product_id
            WHERE ii.invoice_id=? AND ii.quantity_remaining>0
        """, (delivery["invoice_id"],))
        insufficient = [
            {"productName": item["product_name"], "requested": item["quantity_remaining"],
             "available": item["stock"], "unit": item["unit"]}
            for item in items if item["stock"] < item["quantity_remaining"]
        ]
        if insufficient and not input.partial:
            raise ApiError(409, "INSUFFICIENT_STOCK", "สต็อกสำหรับรายการค้างส่งยังไม่เพียงพอ", {"items": insufficient})
        for item in items:
            shipped = min(item["quantity_remaining"], item["stock"]) if input.partial else item["quantity_remaining"]
            if shipped <= 0:
                continue
            new_shipped = item["quantity_shipped"] + shipped
            new_remaining = item["quantity_remaining"] - shipped
            db.execute(
                "UPDATE invoice_items SET quantity_shipped=?,quantity_remaining=?,line_total=? WHERE id=?",
                (new_shipped, new_remaining, round_money(new_shipped * item["unit_price"]), item["id"]),
            )
            db.execute("UPDATE products SET stock=stock-? WHERE id=? AND stock>=?", (shipped, item["product_id"], shipped))
            db.execute(
                "INSERT INTO stock_movements (product_id,movement_type,quantity_delta,reference,user_id) VALUES (?, 'out', ?, ?, ?)",
                (item["product_id"], -shipped, delivery["delivery_no"], user["id"]),
            )
        remaining_row = row(db, "SELECT COUNT(*) AS count FROM invoice_items WHERE invoice_id=? AND quantity_remaining>0", (delivery["invoice_id"],))
        remaining = remaining_row["count"]
        status = "partial" if remaining else "delivered"
        db.execute("UPDATE deliveries SET status=?,confirmed_at=CURRENT_TIMESTAMP WHERE id=?", (status, delivery_id))
        invoice = row(db, "SELECT * FROM invoices WHERE id=?", (delivery["invoice_id"],))
        line = row(db, "SELECT COALESCE(SUM(line_total),0) AS subtotal FROM invoice_items WHERE invoice_id=?", (delivery["invoice_id"],))
        subtotal = round_money(line["subtotal"])
        vat, total = calculate_vat(subtotal, invoice["vat_mode"])
        db.execute("UPDATE invoices SET subtotal=?,vat=?,total=? WHERE id=?", (subtotal, vat, total, delivery["invoice_id"]))
        paid_row = row(db, "SELECT COALESCE(SUM(amount),0) AS amount FROM payments WHERE invoice_id=?", (delivery["invoice_id"],))
        paid = float(paid_row["amount"])
        invoice_status = "paid" if paid >= total - 0.001 else "partial" if paid > 0 else "unpaid"
        db.execute("UPDATE invoices SET status=? WHERE id=?", (invoice_status, delivery["invoice_id"]))
        db.commit()
    except ApiError:
        db.rollback()
        raise
    return {"status": status, "remainingItems": remaining}


@app.get("/api/reports/sales")
def sales_report(request: Request, db: AppSession = Depends(get_db), _user=Depends(require_role("admin", "manager", "accountant", "sales"))):
    from_date = request.query_params.get("from", "")
    to_date = request.query_params.get("to", "")
    category = request.query_params.get("category", "")
    if len(from_date) != 10 or len(to_date) != 10:
        raise ApiError(400, "VALIDATION_ERROR", "กรุณาตรวจสอบข้อมูลที่กรอก")
    try:
        datetime.strptime(from_date, "%Y-%m-%d")
        datetime.strptime(to_date, "%Y-%m-%d")
    except ValueError:
        raise ApiError(400, "VALIDATION_ERROR", "กรุณาตรวจสอบข้อมูลที่กรอก")
    rows_result = rows(db, """
        SELECT ii.product_id AS productId,ii.product_name AS productName,ii.unit,p.category,
          SUM(ii.quantity_shipped) AS quantity,SUM(ii.line_total) AS sales
        FROM invoices i JOIN invoice_items ii ON ii.invoice_id=i.id JOIN products p ON p.id=ii.product_id
        WHERE i.issue_date BETWEEN ? AND ? AND (?='' OR p.category=?)
        GROUP BY ii.product_id,ii.product_name,ii.unit,p.category ORDER BY sales DESC
    """, (from_date, to_date, category, category))
    totals = row(db, """
        SELECT COUNT(DISTINCT i.id) AS invoiceCount,COALESCE(SUM(ii.line_total),0) AS sales
        FROM invoices i JOIN invoice_items ii ON ii.invoice_id=i.id JOIN products p ON p.id=ii.product_id
        WHERE i.issue_date BETWEEN ? AND ? AND (?='' OR p.category=?)
    """, (from_date, to_date, category, category))
    return {**totals, "products": rows_result}


@app.get("/api/dashboard")
def dashboard(request: Request, db: AppSession = Depends(get_db), user=Depends(require_user)):
    period = request.query_params.get("period", "month")
    if period not in ("month", "week", "year"):
        raise ApiError(400, "VALIDATION_ERROR", "กรุณาตรวจสอบข้อมูลที่กรอก")
    now = datetime.now()
    today = now.strftime("%Y-%m-%d")
    if period == "year":
        from_date = f"{now.year}-01-01"
        previous_from = f"{now.year-1}-01-01"
        previous_to = f"{now.year-1}-12-31"
    elif period == "week":
        start = now - timedelta(days=(now.weekday()))
        from_date = start.strftime("%Y-%m-%d")
        previous_start = start - timedelta(days=7)
        previous_from = previous_start.strftime("%Y-%m-%d")
        previous_to = (start - timedelta(days=1)).strftime("%Y-%m-%d")
    else:
        from_date = f"{now.year}-{now.month:02d}-01"
        previous_month = (now.replace(day=1) - timedelta(days=1)).replace(day=1)
        previous_from = previous_month.strftime("%Y-%m-%d")
        previous_to = (now.replace(day=1) - timedelta(days=1)).strftime("%Y-%m-%d")
    sales = row(db, "SELECT COALESCE(SUM(total),0) AS value,COUNT(*) AS count FROM invoices WHERE issue_date BETWEEN ? AND ?", (from_date, today))
    previous_sales = row(db, "SELECT COALESCE(SUM(total),0) AS value FROM invoices WHERE issue_date BETWEEN ? AND ?", (previous_from, previous_to))
    grouping = "substr(issue_date,1,7)" if period == "year" else "issue_date"
    trend_rows = rows(db, f"""
        SELECT {grouping} AS bucket,COALESCE(SUM(total),0) AS sales
        FROM invoices WHERE issue_date BETWEEN ? AND ? GROUP BY bucket
    """, (from_date, today))
    trend_map = {item["bucket"]: item["sales"] for item in trend_rows}
    if period == "year":
        buckets = [f"{now.year}-{month:02d}" for month in range(1, 13)]
    else:
        current = datetime.strptime(from_date, "%Y-%m-%d")
        end = now
        buckets = []
        while current <= end:
            buckets.append(current.strftime("%Y-%m-%d"))
            current += timedelta(days=1)
    sales_trend = [{"period": bucket, "sales": trend_map.get(bucket, 0)} for bucket in buckets]
    outstanding = row(db, """
        SELECT COALESCE(SUM(CASE WHEN i.total-COALESCE(p.amount,0)>0
          THEN i.total-COALESCE(p.amount,0) ELSE 0 END),0) AS value,
          COUNT(*) AS count
        FROM invoices i LEFT JOIN (SELECT invoice_id,SUM(amount) AS amount FROM payments GROUP BY invoice_id) p ON p.invoice_id=i.id
        WHERE i.status!='paid'
    """)
    status = row(db, """
        SELECT COALESCE(SUM(CASE WHEN i.status='paid' THEN i.total ELSE 0 END),0) AS paid,
          SUM(CASE WHEN i.status!='paid' AND i.due_date<? THEN 1 ELSE 0 END) AS overdue
        FROM invoices i
    """, (today,))
    summary = {
        "sales": sales["value"], "orders": sales["count"], "previousSales": previous_sales["value"],
        "salesTrend": sales_trend, "outstanding": outstanding["value"],
        "outstandingCount": outstanding["count"], "paid": status["paid"],
        "overdueInvoices": status["overdue"] or 0,
    }
    if user["role"] != "accountant":
        summary["pendingQuotes"] = row(db, "SELECT COUNT(*) AS count FROM quotations WHERE status IN ('draft','approved')")["count"]
    if user["role"] not in ("sales", "accountant"):
        summary["lowStock"] = row(db, "SELECT COUNT(*) AS count FROM products WHERE active=1 AND stock<minimum_stock")["count"]
    return summary


def frontend_file(path: str):
    response = FileResponse(FRONTEND_DIR / path)
    response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/", include_in_schema=False)
@app.get("/login", include_in_schema=False)
def frontend_login(request: Request, db: AppSession = Depends(get_db)):
    user_id = request.session.get("userId")
    user = row(db, "SELECT active FROM users WHERE id=?", (user_id,)) if user_id else None
    if user and user["active"]:
        return RedirectResponse("/app", status_code=303)
    if user_id:
        request.session.clear()
    return frontend_file("login.html")


@app.get("/app", include_in_schema=False)
@app.get("/index.html", include_in_schema=False)
def frontend_app(request: Request, db: AppSession = Depends(get_db)):
    user_id = request.session.get("userId")
    user = row(db, "SELECT active FROM users WHERE id=?", (user_id,)) if user_id else None
    if not user or not user["active"]:
        if user_id:
            request.session.clear()
        return RedirectResponse("/login", status_code=303)
    return frontend_file("index.html")


app.mount("/js", StaticFiles(directory=FRONTEND_DIR / "js"), name="frontend-js")
app.mount("/styles", StaticFiles(directory=FRONTEND_DIR / "styles"), name="frontend-styles")
app.mount("/partials", StaticFiles(directory=FRONTEND_DIR / "partials"), name="frontend-partials")
