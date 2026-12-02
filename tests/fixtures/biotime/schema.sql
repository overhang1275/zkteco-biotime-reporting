CREATE TABLE personnel_department (
  id INTEGER PRIMARY KEY,
  dept_code VARCHAR(50) NOT NULL UNIQUE,
  dept_name VARCHAR(100) NOT NULL,
  is_default BOOLEAN NOT NULL,
  company_id INTEGER,
  parent_dept_id INTEGER
);

CREATE TABLE personnel_position (
  id INTEGER PRIMARY KEY,
  position_name VARCHAR(100) NOT NULL
);

CREATE TABLE personnel_employee (
  id INTEGER PRIMARY KEY,
  emp_code BIGINT NOT NULL UNIQUE,
  first_name VARCHAR(25),
  last_name VARCHAR(25),
  department_id INTEGER REFERENCES personnel_department(id),
  position_id INTEGER REFERENCES personnel_position(id)
);

CREATE TABLE iclock_transaction (
  id BIGSERIAL PRIMARY KEY,
  emp_id INTEGER REFERENCES personnel_employee(id),
  punch_time TIMESTAMPTZ NOT NULL,
  terminal_alias VARCHAR(50)
);
