-- SQLModel schema for local XAMPP MySQL/MariaDB.

-- Import this file to create the empty application database and tables.

-- The backend creates the first Admin account during startup.

CREATE DATABASE IF NOT EXISTS charoensup CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

USE charoensup;

CREATE TABLE IF NOT EXISTS customers (
	id INTEGER NOT NULL AUTO_INCREMENT, 
	name VARCHAR(160) NOT NULL, 
	contact_name VARCHAR(100) NOT NULL DEFAULT '', 
	phone VARCHAR(40) NOT NULL DEFAULT '', 
	email VARCHAR(120) NOT NULL DEFAULT '', 
	address VARCHAR(500) NOT NULL DEFAULT '', 
	tax_id VARCHAR(20) NOT NULL DEFAULT '', 
	customer_type VARCHAR(20) NOT NULL DEFAULT 'retail', 
	active BOOL NOT NULL DEFAULT 1, 
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS products (
	id INTEGER NOT NULL AUTO_INCREMENT, 
	name VARCHAR(120) NOT NULL, 
	category VARCHAR(80) NOT NULL, 
	unit VARCHAR(30) NOT NULL, 
	price FLOAT NOT NULL, 
	stock INTEGER NOT NULL DEFAULT 0, 
	minimum_stock INTEGER NOT NULL DEFAULT 0, 
	active BOOL NOT NULL DEFAULT 1, 
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT ck_products_price CHECK (price >= 0), 
	CONSTRAINT ck_products_stock CHECK (stock >= 0), 
	CONSTRAINT ck_products_minimum_stock CHECK (minimum_stock >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessions (
	sid VARCHAR(255) NOT NULL, 
	sess TEXT NOT NULL, 
	expires INTEGER NOT NULL, 
	PRIMARY KEY (sid)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS users (
	id INTEGER NOT NULL AUTO_INCREMENT, 
	username VARCHAR(64) NOT NULL, 
	display_name VARCHAR(100) NOT NULL, 
	password_hash VARCHAR(255) NOT NULL, 
	`role` VARCHAR(24) NOT NULL, 
	active BOOL NOT NULL DEFAULT 1, 
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT ck_users_role CHECK (role IN ('admin','manager','staff','sales','accountant','store')), 
	UNIQUE (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS quotations (
	id INTEGER NOT NULL AUTO_INCREMENT, 
	quote_no VARCHAR(40) NOT NULL, 
	customer_id INTEGER NOT NULL, 
	created_by INTEGER NOT NULL, 
	issue_date VARCHAR(10) NOT NULL, 
	valid_until VARCHAR(10) NOT NULL, 
	subtotal FLOAT NOT NULL, 
	vat_mode VARCHAR(12) NOT NULL, 
	vat FLOAT NOT NULL, 
	total FLOAT NOT NULL, 
	status VARCHAR(16) NOT NULL DEFAULT 'draft', 
	note VARCHAR(1000) NOT NULL DEFAULT '', 
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT ck_quotations_vat_mode CHECK (vat_mode IN ('none','included','excluded')), 
	CONSTRAINT ck_quotations_status CHECK (status IN ('draft','approved','converted','cancelled')), 
	UNIQUE (quote_no), 
	FOREIGN KEY(customer_id) REFERENCES customers (id), 
	FOREIGN KEY(created_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS stock_movements (
	id INTEGER NOT NULL AUTO_INCREMENT, 
	product_id INTEGER NOT NULL, 
	movement_type VARCHAR(16) NOT NULL, 
	quantity_delta INTEGER NOT NULL, 
	reference VARCHAR(120) NOT NULL DEFAULT '', 
	user_id INTEGER, 
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT ck_stock_movements_type CHECK (movement_type IN ('in','out','adjust')), 
	FOREIGN KEY(product_id) REFERENCES products (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS invoices (
	id INTEGER NOT NULL AUTO_INCREMENT, 
	invoice_no VARCHAR(40) NOT NULL, 
	quotation_id INTEGER, 
	customer_id INTEGER NOT NULL, 
	created_by INTEGER NOT NULL, 
	issue_date VARCHAR(10) NOT NULL, 
	due_date VARCHAR(10) NOT NULL, 
	subtotal FLOAT NOT NULL, 
	vat_mode VARCHAR(12) NOT NULL, 
	vat FLOAT NOT NULL, 
	total FLOAT NOT NULL, 
	status VARCHAR(12) NOT NULL DEFAULT 'unpaid', 
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT ck_invoices_vat_mode CHECK (vat_mode IN ('none','included','excluded')), 
	CONSTRAINT ck_invoices_status CHECK (status IN ('unpaid','partial','paid')), 
	UNIQUE (invoice_no), 
	FOREIGN KEY(quotation_id) REFERENCES quotations (id), 
	FOREIGN KEY(customer_id) REFERENCES customers (id), 
	FOREIGN KEY(created_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS quotation_items (
	id INTEGER NOT NULL AUTO_INCREMENT, 
	quotation_id INTEGER NOT NULL, 
	product_id INTEGER, 
	product_name VARCHAR(120) NOT NULL, 
	unit VARCHAR(30) NOT NULL, 
	quantity INTEGER NOT NULL, 
	unit_price FLOAT NOT NULL, 
	line_total FLOAT NOT NULL, 
	PRIMARY KEY (id), 
	CONSTRAINT ck_quotation_items_quantity CHECK (quantity > 0), 
	CONSTRAINT ck_quotation_items_unit_price CHECK (unit_price >= 0), 
	FOREIGN KEY(quotation_id) REFERENCES quotations (id), 
	FOREIGN KEY(product_id) REFERENCES products (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS deliveries (
	id INTEGER NOT NULL AUTO_INCREMENT, 
	delivery_no VARCHAR(40) NOT NULL, 
	invoice_id INTEGER NOT NULL, 
	status VARCHAR(12) NOT NULL DEFAULT 'pending', 
	confirmed_at DATETIME, 
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT ck_deliveries_status CHECK (status IN ('pending','partial','delivered')), 
	UNIQUE (delivery_no), 
	UNIQUE (invoice_id), 
	FOREIGN KEY(invoice_id) REFERENCES invoices (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS invoice_items (
	id INTEGER NOT NULL AUTO_INCREMENT, 
	invoice_id INTEGER NOT NULL, 
	product_id INTEGER, 
	product_name VARCHAR(120) NOT NULL, 
	unit VARCHAR(30) NOT NULL, 
	quantity INTEGER NOT NULL, 
	quantity_shipped INTEGER NOT NULL DEFAULT 0, 
	quantity_remaining INTEGER NOT NULL DEFAULT 0, 
	unit_price FLOAT NOT NULL, 
	line_total FLOAT NOT NULL, 
	PRIMARY KEY (id), 
	CONSTRAINT ck_invoice_items_quantity CHECK (quantity > 0), 
	CONSTRAINT ck_invoice_items_unit_price CHECK (unit_price >= 0), 
	FOREIGN KEY(invoice_id) REFERENCES invoices (id), 
	FOREIGN KEY(product_id) REFERENCES products (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payments (
	id INTEGER NOT NULL AUTO_INCREMENT, 
	receipt_no VARCHAR(40) NOT NULL, 
	invoice_id INTEGER NOT NULL, 
	amount FLOAT NOT NULL, 
	payment_date VARCHAR(10) NOT NULL, 
	method VARCHAR(20) NOT NULL, 
	created_by INTEGER NOT NULL, 
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT ck_payments_amount CHECK (amount > 0), 
	UNIQUE (receipt_no), 
	FOREIGN KEY(invoice_id) REFERENCES invoices (id), 
	FOREIGN KEY(created_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
