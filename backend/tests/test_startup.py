import asyncio
import calendar
import inspect
import json
import os
import unittest
from datetime import date
from types import SimpleNamespace
from unittest.mock import patch

import bcrypt
from fastapi.exceptions import RequestValidationError
from sqlalchemy.dialects import mysql
from sqlalchemy.schema import CreateTable

import database
import main


class FakeResult:
    def __init__(self, rows=()):
        self._rows = rows

    def fetchone(self):
        return self._rows[0] if self._rows else None

    def fetchall(self):
        return [SimpleNamespace(_mapping=row) for row in self._rows]


class FakeSession:
    def __init__(self, user_count=0, active_admins=0):
        self.user_count = user_count
        self.active_admins = active_admins
        self.inserted_user = None
        self.report_query = None
        self.report_params = None

    def execute(self, statement, params=()):
        normalized = " ".join(statement.split())
        if normalized == "SELECT COUNT(*) FROM users":
            return FakeResult([(self.user_count,)])
        if normalized.startswith("INSERT INTO users"):
            self.inserted_user = params
            self.user_count += 1
            self.active_admins += 1
            return FakeResult()
        if normalized.startswith("SELECT COUNT(*) FROM users WHERE role='admin'"):
            return FakeResult([(self.active_admins,)])
        if "FROM products p LEFT JOIN stock_movements" in normalized:
            self.report_query = normalized
            self.report_params = params
            return FakeResult(
                [{
                    "productName": "สบู่",
                    "unit": "ชิ้น",
                    "currentStock": 4,
                    "imported": 12,
                    "outgoing": 5,
                    "monthEndStock": 7,
                }]
            )
        raise AssertionError(f"Unexpected SQL in test: {normalized}")

    def commit(self):
        pass


class StartupTests(unittest.TestCase):
    def test_creates_first_admin_from_environment(self):
        password = "Test-Admin-Password-123!"
        session = FakeSession()
        with patch.dict(os.environ, {"ADMIN_USERNAME": "test_admin", "ADMIN_PASSWORD": password}):
            database.ensure_admin(session)

        username, display_name, password_hash = session.inserted_user
        self.assertEqual((username, display_name), ("test_admin", "ผู้ดูแลระบบ"))
        self.assertTrue(bcrypt.checkpw(password.encode(), password_hash.encode()))
        self.assertEqual(session.active_admins, 1)

    def test_requires_admin_credentials_for_empty_database(self):
        session = FakeSession()
        with patch.dict(os.environ, {}, clear=True):
            with self.assertRaisesRegex(RuntimeError, "ADMIN_USERNAME"):
                database.ensure_admin(session)

    def test_requires_an_active_admin_in_existing_database(self):
        session = FakeSession(user_count=1)
        with patch.dict(os.environ, {}, clear=True):
            with self.assertRaisesRegex(RuntimeError, "No active Admin"):
                database.ensure_admin(session)

    def test_sqlite_database_url_is_rejected(self):
        with patch.dict(os.environ, {"DATABASE_URL": "sqlite:///legacy.sqlite"}, clear=True):
            with self.assertRaisesRegex(ValueError, "SQLite is not supported"):
                database.build_database_url()

    def test_default_database_url_uses_mysql(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(database.build_database_url().drivername, "mysql+pymysql")

    def test_request_validation_uses_api_error_shape(self):
        error = RequestValidationError(
            [{"type": "missing", "loc": ("body", "name"), "msg": "Field required", "input": None}]
        )
        response = asyncio.run(main.request_validation_error_handler(None, error))

        self.assertEqual(response.status_code, 400)
        self.assertEqual(
            json.loads(response.body),
            {
                "error": {
                    "code": "VALIDATION_ERROR",
                    "message": "กรุณาตรวจสอบข้อมูลที่กรอก",
                    "details": [{"field": "name", "message": "Field required"}],
                }
            },
        )

    def test_sqlmodel_tables_compile_for_mysql(self):
        for table in database.SQLModel.metadata.sorted_tables:
            statement = str(CreateTable(table).compile(dialect=mysql.dialect()))
            self.assertIn("CREATE TABLE", statement)

    def test_monthly_stock_report_uses_month_boundaries_and_returns_session_rows(self):
        month = date.today().strftime("%Y-%m")
        month_start = f"{month}-01"
        month_end = f"{month}-{calendar.monthrange(date.today().year, date.today().month)[1]:02d}"
        session = FakeSession()
        report = main.stock_monthly(month, session, {"role": "admin"})

        self.assertEqual(len(report), 1)
        self.assertEqual(
            {key: report[0][key] for key in ("currentStock", "imported", "outgoing", "monthEndStock")},
            {"currentStock": 4, "imported": 12, "outgoing": 5, "monthEndStock": 7},
        )
        self.assertEqual(session.report_params, (month_start, month_end, month_start, month_end, month_end))
        self.assertIn("movement_type='in'", session.report_query)
        self.assertIn("movement_type='out'", session.report_query)

    def test_monthly_stock_report_rejects_future_months(self):
        with self.assertRaisesRegex(main.ApiError, "เดือนในอนาคต"):
            main.stock_monthly("2999-01", None, {"role": "admin"})

    def test_new_user_roles_are_limited_to_the_current_roles(self):
        base = {"username": "new_user", "displayName": "New User", "password": "Long-enough-password"}
        for role in ("admin", "sales", "accountant", "store"):
            self.assertEqual(main.CreateUserInput(**base, role=role).role, role)
        with self.assertRaises(ValueError):
            main.CreateUserInput(**base, role="manager")

    def test_role_api_matrix_keeps_read_and_write_boundaries(self):
        def request(method, path):
            return SimpleNamespace(method=method, url=SimpleNamespace(path=path))

        sales_request = request("POST", "/api/quotes")
        self.assertEqual(main.check_api_role(sales_request, {"role": "sales"})["role"], "sales")

        sales_customer = request("POST", "/api/customers")
        self.assertEqual(main.check_api_role(sales_customer, {"role": "sales"})["role"], "sales")

        sales_movements = request("GET", "/api/stock/movements")
        self.assertEqual(main.check_api_role(sales_movements, {"role": "sales"})["role"], "sales")

        sales_stock_as_of = request("GET", "/api/stock/as-of")
        self.assertEqual(main.check_api_role(sales_stock_as_of, {"role": "sales"})["role"], "sales")

        store_stock = request("POST", "/api/stock/adjust")
        self.assertEqual(main.check_api_role(store_stock, {"role": "store"})["role"], "store")

        with self.assertRaises(main.ApiError):
            main.check_api_role(request("POST", "/api/stock/adjust"), {"role": "sales"})

        with self.assertRaises(main.ApiError):
            main.check_api_role(request("POST", "/api/quotes"), {"role": "accountant"})

    def test_sales_can_read_only_three_recent_stock_movements(self):
        request = SimpleNamespace(method="GET", url=SimpleNamespace(path="/api/stock/movements"))
        dependency = inspect.signature(main.stock_movements).parameters["_user"].default.dependency
        self.assertEqual(dependency(request, {"role": "sales"})["role"], "sales")
        with patch.object(main, "rows", return_value=[]) as query_rows:
            main.stock_movements(None, {"role": "sales"})
            self.assertEqual(query_rows.call_args.args[2], (3,))
            main.stock_movements(None, {"role": "admin"})
            self.assertEqual(query_rows.call_args.args[2], (100,))

    def test_sales_can_read_historical_stock_without_write_access(self):
        request = SimpleNamespace(method="GET", url=SimpleNamespace(path="/api/stock/as-of"))
        dependency = inspect.signature(main.stock_as_of).parameters["_user"].default.dependency
        self.assertEqual(dependency(request, {"role": "sales"})["role"], "sales")
        with self.assertRaises(main.ApiError):
            main.check_api_role(
                SimpleNamespace(method="POST", url=SimpleNamespace(path="/api/stock/adjust")),
                {"role": "sales"},
            )

    def test_delete_product_blocks_products_with_history(self):
        request = SimpleNamespace()
        with patch.object(main, "require_csrf"), patch.object(
            main,
            "row",
            side_effect=[
                {"id": 7, "stock": 0},
                {"quotationItems": 0, "invoiceItems": 1, "stockMovements": 0},
            ],
        ):
            with self.assertRaises(main.ApiError):
                main.delete_product(7, request, None, {"role": "admin"})

    def test_delete_product_blocks_nonzero_stock(self):
        request = SimpleNamespace()
        with patch.object(main, "require_csrf"), patch.object(
            main,
            "row",
            side_effect=[
                {"id": 7, "stock": 2},
                {"quotationItems": 0, "invoiceItems": 0, "stockMovements": 0},
            ],
        ):
            with self.assertRaises(main.ApiError):
                main.delete_product(7, request, None, {"role": "admin"})

    def test_delete_product_removes_only_unused_zero_stock_products(self):
        class ProductSession:
            def __init__(self):
                self.statement = None
                self.committed = False

            def execute(self, statement, params):
                self.statement = statement
                self.params = params
                return SimpleNamespace(rowcount=1)

            def commit(self):
                self.committed = True

        session = ProductSession()
        request = SimpleNamespace()
        with patch.object(main, "require_csrf"), patch.object(
            main,
            "row",
            side_effect=[
                {"id": 7, "stock": 0},
                {"quotationItems": 0, "invoiceItems": 0, "stockMovements": 0},
            ],
        ):
            result = main.delete_product(7, request, session, {"role": "admin"})

        self.assertEqual(result, {"ok": True})
        self.assertIn("DELETE FROM products", session.statement)
        self.assertEqual(session.params, (7,))
        self.assertTrue(session.committed)

    def test_product_deactivation_remains_a_soft_delete(self):
        class ProductSession:
            def __init__(self):
                self.statement = None
                self.committed = False

            def execute(self, statement, params):
                self.statement = statement
                return SimpleNamespace(rowcount=1)

            def commit(self):
                self.committed = True

        session = ProductSession()
        with patch.object(main, "require_csrf"):
            result = main.deactivate_product(7, SimpleNamespace(), session, {"role": "admin"})

        self.assertEqual(result, {"ok": True})
        self.assertIn("UPDATE products SET active=0", session.statement)
        self.assertTrue(session.committed)

    def test_admin_and_store_can_confirm_delivery(self):
        request = SimpleNamespace(
            method="POST",
            url=SimpleNamespace(path="/api/deliveries/12/confirm"),
        )
        dependency = inspect.signature(main.confirm_delivery).parameters["user"].default.dependency
        self.assertEqual(dependency(request, {"role": "store"})["role"], "store")
        self.assertEqual(dependency(request, {"role": "admin"})["role"], "admin")
        for role in ("manager", "accountant", "sales", "staff"):
            with self.subTest(endpoint_role=role), self.assertRaises(main.ApiError):
                dependency(request, {"role": role})


if __name__ == "__main__":
    unittest.main()
