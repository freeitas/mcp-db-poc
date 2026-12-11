-- Sample schema (alwaysPass-like). Owned by the app/superuser role, NOT by agent_reader.
CREATE TABLE clients (
  id    int PRIMARY KEY,
  name  text NOT NULL,
  plan  text NOT NULL
);
COMMENT ON TABLE clients IS 'Customers of alwaysPass. One row per client account.';

CREATE TABLE sites (
  id        int PRIMARY KEY,
  client_id int NOT NULL REFERENCES clients(id),
  origin    text NOT NULL,
  name      text NOT NULL
);
COMMENT ON TABLE sites IS 'Websites (origins) monitored for a client.';
COMMENT ON COLUMN sites.origin IS 'Site origin, e.g. https://www.example.com';

CREATE TABLE rum_metrics (
  id        bigserial PRIMARY KEY,
  client_id int  NOT NULL REFERENCES clients(id),
  site_id   int  NOT NULL REFERENCES sites(id),
  date      date NOT NULL,
  metric    text NOT NULL CHECK (metric IN ('LCP','INP','CLS')),
  device    text NOT NULL CHECK (device IN ('desktop','mobile')),
  value     numeric NOT NULL
);
COMMENT ON TABLE rum_metrics IS 'Real-user Core Web Vitals samples, one row per page view and metric.';
COMMENT ON COLUMN rum_metrics.value IS 'LCP and INP in milliseconds, CLS unitless.';
CREATE INDEX ON rum_metrics (client_id, metric, date);

CREATE TABLE client_contacts (
  id        int PRIMARY KEY,
  client_id int NOT NULL REFERENCES clients(id),
  name      text NOT NULL,
  email     text NOT NULL,
  phone     text NOT NULL
);
COMMENT ON TABLE client_contacts IS 'Contacts at a client. email is masked by the MCP server; phone is not readable by agents.';

-- Sensitive tables: never granted to agent_reader (denied by default).
CREATE TABLE api_keys (
  id        int PRIMARY KEY,
  client_id int NOT NULL REFERENCES clients(id),
  key_hash  text NOT NULL
);
CREATE TABLE app_users (
  id            int PRIMARY KEY,
  email         text NOT NULL,
  password_hash text NOT NULL
);
