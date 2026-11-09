CREATE TABLE regions (region_id NUMBER(38,0) PRIMARY KEY, region_name STRING);
CREATE TABLE stores (store_id NUMBER(38,0) PRIMARY KEY, region_id NUMBER(38,0) REFERENCES regions(region_id), opened DATE);
CREATE TABLE orders (order_id NUMBER(38,0) PRIMARY KEY, store_id NUMBER(38,0) REFERENCES stores(store_id), amount NUMBER(12,2), placed_at TIMESTAMP_NTZ);
