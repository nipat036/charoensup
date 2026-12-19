from datetime import datetime

from sqlalchemy import Boolean, CheckConstraint, Column, DateTime, Float, Integer, String, Text, text
from sqlmodel import Field, SQLModel


class User(SQLModel, table=True):
    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint(
            "role IN ('admin','manager','staff','sales','accountant','store')",
            name="ck_users_role",
        ),
    )

    id: int | None = Field(default=None, primary_key=True)
    username: str = Field(sa_column=Column(String(64), nullable=False, unique=True))
    display_name: str = Field(sa_column=Column(String(100), nullable=False))
    password_hash: str = Field(sa_column=Column(String(255), nullable=False))
    role: str = Field(sa_column=Column(String(24), nullable=False))
    active: bool = Field(default=True, sa_column=Column(Boolean, nullable=False, server_default=text("1")))
    created_at: datetime | None = Field(
        default=None,
        sa_column=Column(DateTime, nullable=False, server_default=text("CURRENT_TIMESTAMP")),
    )


class Customer(SQLModel, table=True):
    __tablename__ = "customers"

    id: int | None = Field(default=None, primary_key=True)
    name: str = Field(sa_column=Column(String(160), nullable=False))
    contact_name: str = Field(
        default="",
        sa_column=Column(String(100), nullable=False, server_default=text("''")),
    )
    phone: str = Field(default="", sa_column=Column(String(40), nullable=False, server_default=text("''")))
    email: str = Field(default="", sa_column=Column(String(120), nullable=False, server_default=text("''")))
    address: str = Field(default="", sa_column=Column(String(500), nullable=False, server_default=text("''")))
    tax_id: str = Field(default="", sa_column=Column(String(20), nullable=False, server_default=text("''")))
    customer_type: str = Field(
        default="retail",
        sa_column=Column(String(20), nullable=False, server_default=text("'retail'")),
    )
    active: bool = Field(default=True, sa_column=Column(Boolean, nullable=False, server_default=text("1")))
    created_at: datetime | None = Field(
        default=None,
        sa_column=Column(DateTime, nullable=False, server_default=text("CURRENT_TIMESTAMP")),
    )


class Product(SQLModel, table=True):
    __tablename__ = "products"
    __table_args__ = (
        CheckConstraint("price >= 0", name="ck_products_price"),
        CheckConstraint("stock >= 0", name="ck_products_stock"),
        CheckConstraint("minimum_stock >= 0", name="ck_products_minimum_stock"),
    )

    id: int | None = Field(default=None, primary_key=True)
    name: str = Field(sa_column=Column(String(120), nullable=False))
    category: str = Field(sa_column=Column(String(80), nullable=False))
    unit: str = Field(sa_column=Column(String(30), nullable=False))
    price: float = Field(sa_column=Column(Float, nullable=False))
    stock: int = Field(default=0, sa_column=Column(Integer, nullable=False, server_default=text("0")))
    minimum_stock: int = Field(
        default=0,
        sa_column=Column(Integer, nullable=False, server_default=text("0")),
    )
    active: bool = Field(default=True, sa_column=Column(Boolean, nullable=False, server_default=text("1")))
    created_at: datetime | None = Field(
        default=None,
        sa_column=Column(DateTime, nullable=False, server_default=text("CURRENT_TIMESTAMP")),
    )


class Quotation(SQLModel, table=True):
    __tablename__ = "quotations"
    __table_args__ = (
        CheckConstraint("vat_mode IN ('none','included','excluded')", name="ck_quotations_vat_mode"),
        CheckConstraint(
            "status IN ('draft','approved','converted','cancelled')",
            name="ck_quotations_status",
        ),
    )

    id: int | None = Field(default=None, primary_key=True)
    quote_no: str = Field(sa_column=Column(String(40), nullable=False, unique=True))
    customer_id: int = Field(foreign_key="customers.id")
    created_by: int = Field(foreign_key="users.id")
    issue_date: str = Field(sa_column=Column(String(10), nullable=False))
    valid_until: str = Field(sa_column=Column(String(10), nullable=False))
    subtotal: float
    vat_mode: str = Field(sa_column=Column(String(12), nullable=False))
    vat: float
    total: float
    status: str = Field(default="draft", sa_column=Column(String(16), nullable=False, server_default=text("'draft'")))
    note: str = Field(
        default="",
        sa_column=Column(String(1000), nullable=False, server_default=text("''")),
    )
    created_at: datetime | None = Field(
        default=None,
        sa_column=Column(DateTime, nullable=False, server_default=text("CURRENT_TIMESTAMP")),
    )


class QuotationItem(SQLModel, table=True):
    __tablename__ = "quotation_items"
    __table_args__ = (
        CheckConstraint("quantity > 0", name="ck_quotation_items_quantity"),
        CheckConstraint("unit_price >= 0", name="ck_quotation_items_unit_price"),
    )

    id: int | None = Field(default=None, primary_key=True)
    quotation_id: int = Field(foreign_key="quotations.id")
    product_id: int | None = Field(default=None, foreign_key="products.id")
    product_name: str = Field(sa_column=Column(String(120), nullable=False))
    unit: str = Field(sa_column=Column(String(30), nullable=False))
    quantity: int
    unit_price: float
    line_total: float


class Invoice(SQLModel, table=True):
    __tablename__ = "invoices"
    __table_args__ = (
        CheckConstraint("vat_mode IN ('none','included','excluded')", name="ck_invoices_vat_mode"),
        CheckConstraint("status IN ('unpaid','partial','paid')", name="ck_invoices_status"),
    )

    id: int | None = Field(default=None, primary_key=True)
    invoice_no: str = Field(sa_column=Column(String(40), nullable=False, unique=True))
    quotation_id: int | None = Field(default=None, foreign_key="quotations.id")
    customer_id: int = Field(foreign_key="customers.id")
    created_by: int = Field(foreign_key="users.id")
    issue_date: str = Field(sa_column=Column(String(10), nullable=False))
    due_date: str = Field(sa_column=Column(String(10), nullable=False))
    subtotal: float
    vat_mode: str = Field(sa_column=Column(String(12), nullable=False))
    vat: float
    total: float
    status: str = Field(
        default="unpaid",
        sa_column=Column(String(12), nullable=False, server_default=text("'unpaid'")),
    )
    created_at: datetime | None = Field(
        default=None,
        sa_column=Column(DateTime, nullable=False, server_default=text("CURRENT_TIMESTAMP")),
    )


class InvoiceItem(SQLModel, table=True):
    __tablename__ = "invoice_items"
    __table_args__ = (
        CheckConstraint("quantity > 0", name="ck_invoice_items_quantity"),
        CheckConstraint("unit_price >= 0", name="ck_invoice_items_unit_price"),
    )

    id: int | None = Field(default=None, primary_key=True)
    invoice_id: int = Field(foreign_key="invoices.id")
    product_id: int | None = Field(default=None, foreign_key="products.id")
    product_name: str = Field(sa_column=Column(String(120), nullable=False))
    unit: str = Field(sa_column=Column(String(30), nullable=False))
    quantity: int
    quantity_shipped: int = Field(
        default=0,
        sa_column=Column(Integer, nullable=False, server_default=text("0")),
    )
    quantity_remaining: int = Field(
        default=0,
        sa_column=Column(Integer, nullable=False, server_default=text("0")),
    )
    unit_price: float
    line_total: float


class Payment(SQLModel, table=True):
    __tablename__ = "payments"
    __table_args__ = (CheckConstraint("amount > 0", name="ck_payments_amount"),)

    id: int | None = Field(default=None, primary_key=True)
    receipt_no: str = Field(sa_column=Column(String(40), nullable=False, unique=True))
    invoice_id: int = Field(foreign_key="invoices.id")
    amount: float
    payment_date: str = Field(sa_column=Column(String(10), nullable=False))
    method: str = Field(sa_column=Column(String(20), nullable=False))
    created_by: int = Field(foreign_key="users.id")
    created_at: datetime | None = Field(
        default=None,
        sa_column=Column(DateTime, nullable=False, server_default=text("CURRENT_TIMESTAMP")),
    )


class Delivery(SQLModel, table=True):
    __tablename__ = "deliveries"
    __table_args__ = (
        CheckConstraint("status IN ('pending','partial','delivered')", name="ck_deliveries_status"),
    )

    id: int | None = Field(default=None, primary_key=True)
    delivery_no: str = Field(sa_column=Column(String(40), nullable=False, unique=True))
    invoice_id: int = Field(foreign_key="invoices.id", unique=True)
    status: str = Field(
        default="pending",
        sa_column=Column(String(12), nullable=False, server_default=text("'pending'")),
    )
    confirmed_at: datetime | None = Field(
        default=None,
        sa_column=Column(DateTime, nullable=True),
    )
    created_at: datetime | None = Field(
        default=None,
        sa_column=Column(DateTime, nullable=False, server_default=text("CURRENT_TIMESTAMP")),
    )


class StockMovement(SQLModel, table=True):
    __tablename__ = "stock_movements"
    __table_args__ = (
        CheckConstraint("movement_type IN ('in','out','adjust')", name="ck_stock_movements_type"),
    )

    id: int | None = Field(default=None, primary_key=True)
    product_id: int = Field(foreign_key="products.id")
    movement_type: str = Field(sa_column=Column(String(16), nullable=False))
    quantity_delta: int
    reference: str = Field(
        default="",
        sa_column=Column(String(120), nullable=False, server_default=text("''")),
    )
    user_id: int | None = Field(default=None, foreign_key="users.id")
    created_at: datetime | None = Field(
        default=None,
        sa_column=Column(DateTime, nullable=False, server_default=text("CURRENT_TIMESTAMP")),
    )


class SessionRecord(SQLModel, table=True):
    __tablename__ = "sessions"

    sid: str = Field(sa_column=Column(String(255), primary_key=True))
    sess: str = Field(sa_column=Column(Text, nullable=False))
    expires: int
