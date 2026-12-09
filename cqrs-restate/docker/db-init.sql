-- One database per service. Runs once, when the Postgres volume is created.
create database orders_db;
create database customers_db;
create database warehouse_db;
create database invoices_db;
create database order_history_db;
