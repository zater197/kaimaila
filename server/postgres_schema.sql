-- 开麦啦生产账务/权威状态目标表（PostgreSQL 15+）
--
-- 这是迁移目标契约，不会被本机启动脚本自动执行。
-- 任何上线前迁移必须先经过 ledger_migration_check.js --strict、人工开户基线审批、
-- 备份恢复演练和事务 outbox 演练；客户端永远不能直连这些表。

CREATE TABLE IF NOT EXISTS km_users (
  user_id TEXT PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen', 'deleted'))
);

CREATE TABLE IF NOT EXISTS km_profiles (
  user_id TEXT PRIMARY KEY REFERENCES km_users(user_id),
  display_name TEXT NOT NULL,
  avatar_ref TEXT NOT NULL DEFAULT '',
  gender TEXT NOT NULL DEFAULT '' CHECK (gender IN ('', 'male', 'female', 'secret')),
  -- 生日属于受保护字段：生产库保存密文和密钥版本，不保存客户端可读明文。
  birth_date_ciphertext BYTEA NOT NULL,
  birth_date_key_version TEXT NOT NULL,
  profile_revision BIGINT NOT NULL DEFAULT 1,
  name_changed_at TIMESTAMPTZ,
  gender_changed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 旧版首登资料允许用户尚未选择性别；兼容已建立的表结构。
ALTER TABLE km_profiles ALTER COLUMN gender SET DEFAULT '';
ALTER TABLE km_profiles DROP CONSTRAINT IF EXISTS km_profiles_gender_check;
ALTER TABLE km_profiles ADD CONSTRAINT km_profiles_gender_check
  CHECK (gender IN ('', 'male', 'female', 'secret'));

CREATE TABLE IF NOT EXISTS km_wallet_accounts (
  user_id TEXT PRIMARY KEY REFERENCES km_users(user_id),
  diamonds BIGINT NOT NULL DEFAULT 0 CHECK (diamonds >= 0),
  expirable_diamonds BIGINT NOT NULL DEFAULT 0 CHECK (expirable_diamonds >= 0),
  free_gift_tickets BIGINT NOT NULL DEFAULT 0 CHECK (free_gift_tickets >= 0),
  expirable_expires_at TIMESTAMPTZ,
  version BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS km_wallet_transactions (
  tx_id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('posted', 'reversed')),
  occurred_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS km_wallet_entries (
  entry_id TEXT PRIMARY KEY,
  tx_id TEXT NOT NULL REFERENCES km_wallet_transactions(tx_id),
  user_id TEXT NOT NULL REFERENCES km_users(user_id),
  bucket TEXT NOT NULL CHECK (bucket IN ('diamonds', 'expirable', 'gold', 'free_gift_ticket', 'ring_fragment')),
  delta BIGINT NOT NULL CHECK (delta <> 0),
  reference TEXT NOT NULL,
  counterpart_user_id TEXT REFERENCES km_users(user_id),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL,
  UNIQUE (user_id, bucket, reference)
);

CREATE TABLE IF NOT EXISTS km_recharge_orders (
  order_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES km_users(user_id),
  client_order_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_order_id TEXT,
  provider_event_id TEXT,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  currency CHAR(3) NOT NULL,
  diamonds BIGINT NOT NULL CHECK (diamonds > 0),
  status TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'refunded', 'failed')),
  callback_digest TEXT,
  refund_provider_order_id TEXT,
  refund_provider_event_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at TIMESTAMPTZ,
  refunded_at TIMESTAMPTZ,
  UNIQUE (user_id, client_order_id),
  UNIQUE (provider, provider_order_id)
);

CREATE TABLE IF NOT EXISTS km_gift_orders (
  order_id TEXT PRIMARY KEY,
  client_order_id TEXT NOT NULL,
  sender_user_id TEXT NOT NULL REFERENCES km_users(user_id),
  receiver_user_id TEXT REFERENCES km_users(user_id),
  room_id TEXT,
  gift_id TEXT NOT NULL,
  gift_count BIGINT NOT NULL CHECK (gift_count > 0),
  total_cost BIGINT NOT NULL CHECK (total_cost >= 0),
  receiver_income_diamonds BIGINT NOT NULL DEFAULT 0 CHECK (receiver_income_diamonds >= 0),
  status TEXT NOT NULL CHECK (status IN ('posted', 'reversed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (sender_user_id, client_order_id)
);

CREATE TABLE IF NOT EXISTS km_event_outbox (
  event_ref TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'done', 'retry', 'uncertain')),
  payload JSONB NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  occurred_at TIMESTAMPTZ NOT NULL,
  available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS km_idempotency_keys (
  scope TEXT NOT NULL,
  actor_user_id TEXT NOT NULL REFERENCES km_users(user_id),
  request_key TEXT NOT NULL,
  response_digest TEXT NOT NULL,
  response_payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, actor_user_id, request_key)
);

-- 关系、动态、运营和其它非账务状态的服务端投影。
-- 钱包余额/流水/订单仍以规范化表为准，adapter 会从 JSON 投影中剔除这些派生桶。
CREATE TABLE IF NOT EXISTS km_state_projections (
  projection_key TEXT PRIMARY KEY,
  version BIGINT NOT NULL DEFAULT 0,
  payload JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 下面是对已经按早期候选 schema 建表环境的幂等补丁；新库可重复执行，
-- 老库不会因为新增免费券或 outbox processing 状态而静默使用旧约束。
ALTER TABLE km_wallet_accounts
  ADD COLUMN IF NOT EXISTS free_gift_tickets BIGINT NOT NULL DEFAULT 0;
ALTER TABLE km_idempotency_keys
  ADD COLUMN IF NOT EXISTS response_payload JSONB;
ALTER TABLE km_recharge_orders
  ADD COLUMN IF NOT EXISTS product_id TEXT NOT NULL DEFAULT '';
ALTER TABLE km_recharge_orders
  ADD COLUMN IF NOT EXISTS provider_event_id TEXT;
ALTER TABLE km_recharge_orders
  ADD COLUMN IF NOT EXISTS refund_provider_order_id TEXT;
ALTER TABLE km_recharge_orders
  ADD COLUMN IF NOT EXISTS refund_provider_event_id TEXT;
ALTER TABLE km_wallet_accounts
  DROP CONSTRAINT IF EXISTS km_wallet_accounts_free_gift_tickets_check;
ALTER TABLE km_wallet_accounts
  ADD CONSTRAINT km_wallet_accounts_free_gift_tickets_check CHECK (free_gift_tickets >= 0);
ALTER TABLE km_gift_orders
  DROP CONSTRAINT IF EXISTS km_gift_orders_total_cost_check;
ALTER TABLE km_gift_orders
  ADD CONSTRAINT km_gift_orders_total_cost_check CHECK (total_cost >= 0);
ALTER TABLE km_event_outbox
  DROP CONSTRAINT IF EXISTS km_event_outbox_status_check;
ALTER TABLE km_event_outbox
  ADD CONSTRAINT km_event_outbox_status_check
  CHECK (status IN ('pending', 'processing', 'done', 'retry', 'uncertain'));
ALTER TABLE km_wallet_entries
  DROP CONSTRAINT IF EXISTS km_wallet_entries_bucket_check;
ALTER TABLE km_wallet_entries
  ADD CONSTRAINT km_wallet_entries_bucket_check
  CHECK (bucket IN ('diamonds', 'expirable', 'gold', 'free_gift_ticket', 'ring_fragment'));

CREATE INDEX IF NOT EXISTS km_wallet_entries_user_time
  ON km_wallet_entries (user_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS km_event_outbox_status_time
  ON km_event_outbox (status, available_at);
CREATE INDEX IF NOT EXISTS km_gift_orders_room_time
  ON km_gift_orders (room_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS km_recharge_provider_event_uq
  ON km_recharge_orders (provider, provider_event_id)
  WHERE provider_event_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS km_recharge_refund_event_uq
  ON km_recharge_orders (provider, refund_provider_event_id)
  WHERE refund_provider_event_id IS NOT NULL;
