/**
 * SQLite 连接与数据库迁移。
 *
 * 使用 Node.js 22.5+ 自带的 node:sqlite，不需要安装 better-sqlite3 等原生依赖。
 * 迁移采用“版本号 + 只追加”的方式：以后要加字段或加表，在 MIGRATIONS 数组末尾
 * 追加一个新的版本即可，已有数据库会自动升级，不需要手工改表。
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { seedDatabase } from './seed.js';

/**
 * 数据库结构迁移列表。每个版本只执行一次。
 * 注意：已经发布的版本不要再改动其中的 SQL；需要变更时追加新版本。
 */
export const MIGRATIONS = [
  {
    version: 1,
    name: 'initial_schema',
    up: `
      -- 顾客：本机体验登录用 device_id 识别，正式微信登录用 openid 识别。
      CREATE TABLE customers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id TEXT UNIQUE,
        openid TEXT UNIQUE,
        name TEXT NOT NULL,
        phone TEXT NOT NULL DEFAULT '',
        department TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- 员工：必须使用工号 + 密码登录，与顾客是完全独立的两套账号。
      CREATE TABLE employees (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employee_no TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('manager', 'kitchen', 'courier')),
        title TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- 会话：登录后发放的随机令牌只保存 SHA-256 摘要。
      CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        subject_type TEXT NOT NULL CHECK (subject_type IN ('customer', 'employee')),
        subject_id INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );
      CREATE INDEX idx_sessions_subject ON sessions(subject_type, subject_id);

      -- 取餐点：工厂园区内的固定送餐位置，订单会保存下单时的快照。
      CREATE TABLE delivery_spots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        address TEXT NOT NULL,
        lat REAL NOT NULL,
        lng REAL NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      -- 菜品：category 为 set(套餐)/dish(单点热菜)/staple(主食汤饮)。
      CREATE TABLE dishes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
        original_price_cents INTEGER,
        category TEXT NOT NULL CHECK (category IN ('set', 'dish', 'staple')),
        image TEXT NOT NULL DEFAULT '',
        tags TEXT NOT NULL DEFAULT '[]',
        is_signature INTEGER NOT NULL DEFAULT 0,
        is_sold_out INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_dishes_category ON dishes(category, sort_order);

      -- 订单：金额全部用“分”保存；取餐点、骑手姓名等保存快照，方便历史查询。
      CREATE TABLE orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        order_no TEXT NOT NULL UNIQUE,
        customer_id INTEGER NOT NULL REFERENCES customers(id),
        rider_id INTEGER REFERENCES employees(id),
        rider_name TEXT NOT NULL DEFAULT '',
        rider_phone TEXT NOT NULL DEFAULT '',
        spot_id INTEGER NOT NULL REFERENCES delivery_spots(id),
        spot_name TEXT NOT NULL,
        spot_address TEXT NOT NULL,
        spot_lat REAL NOT NULL,
        spot_lng REAL NOT NULL,
        contact_name TEXT NOT NULL,
        contact_phone TEXT NOT NULL,
        remark TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'preparing', 'delivering', 'delivered', 'completed', 'cancelled')),
        payment_method TEXT NOT NULL DEFAULT 'offline',
        items_total_cents INTEGER NOT NULL,
        delivery_fee_cents INTEGER NOT NULL DEFAULT 0,
        total_cents INTEGER NOT NULL,
        estimated_arrival_at TEXT NOT NULL,
        placed_at TEXT NOT NULL,
        accepted_at TEXT,
        dispatched_at TEXT,
        delivered_at TEXT,
        completed_at TEXT,
        cancelled_at TEXT,
        cancel_reason TEXT NOT NULL DEFAULT '',
        cancel_actor TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL,
        request_id TEXT,
        UNIQUE (customer_id, request_id)
      );
      CREATE INDEX idx_orders_customer ON orders(customer_id, placed_at DESC);
      CREATE INDEX idx_orders_status ON orders(status, placed_at);
      CREATE INDEX idx_orders_placed ON orders(placed_at);

      -- 订单明细：菜名、图片、单价保存下单时的快照，菜单以后改价不影响历史订单。
      CREATE TABLE order_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        dish_id INTEGER NOT NULL REFERENCES dishes(id),
        dish_name TEXT NOT NULL,
        dish_image TEXT NOT NULL DEFAULT '',
        unit_price_cents INTEGER NOT NULL,
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        subtotal_cents INTEGER NOT NULL
      );
      CREATE INDEX idx_order_items_order ON order_items(order_id);

      -- 订单进度：每一次状态变化都写一条，构成顾客端的“点餐流程”。
      CREATE TABLE order_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        actor_type TEXT NOT NULL DEFAULT 'system',
        actor_name TEXT NOT NULL DEFAULT '系统',
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_order_events_order ON order_events(order_id, created_at, id);

      -- 顾客站内消息：每个订单事件会生成一条，已读时间用于红点计数。
      CREATE TABLE notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL REFERENCES customers(id),
        order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
        event_type TEXT NOT NULL DEFAULT 'order',
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL,
        read_at TEXT
      );
      CREATE INDEX idx_notifications_customer ON notifications(customer_id, created_at DESC);

      -- 食堂公告：面向所有顾客，暂不需要已读状态。
      CREATE TABLE announcements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        is_pinned INTEGER NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      -- 考勤：每个员工每天最多一条记录；work_date 按北京时间计算。
      CREATE TABLE attendance_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employee_id INTEGER NOT NULL REFERENCES employees(id),
        work_date TEXT NOT NULL,
        clock_in_at TEXT NOT NULL,
        clock_out_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (employee_id, work_date)
      );
      CREATE INDEX idx_attendance_employee ON attendance_records(employee_id, work_date DESC);
    `,
  },
];

/**
 * 在一个事务里执行一段操作。出现异常自动回滚，保证订单与事件要么都成功、要么都失败。
 *
 * @template T
 * @param {import('node:sqlite').DatabaseSync} db 数据库连接
 * @param {() => T} fn 要执行的同步函数
 * @returns {T}
 */
export function withTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // 回滚本身失败时保留原始异常，避免掩盖根因。
    }
    throw error;
  }
}

/**
 * 执行尚未应用的迁移。
 *
 * @param {import('node:sqlite').DatabaseSync} db 数据库连接
 */
export function migrateDatabase(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db.prepare('SELECT version FROM schema_migrations').all();
  const applied = new Set(appliedRows.map((row) => Number(row.version)));

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    withTransaction(db, () => {
      db.exec(migration.up);
      db.prepare(
        'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
      ).run(migration.version, migration.name, new Date().toISOString());
    });
  }
}

/**
 * 打开数据库：建目录、开连接、设置 PRAGMA、执行迁移、首次写入演示数据。
 *
 * @param {object} config 应用配置
 * @returns {import('node:sqlite').DatabaseSync}
 */
export function openDatabase(config) {
  if (config.dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
  }

  const db = new DatabaseSync(config.dbPath);

  // 外键约束保证订单明细、订单事件不会指向不存在的订单。
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (config.dbPath !== ':memory:') {
    // WAL 模式让读写可以并发，减少手机集中下单时的等待。
    db.exec('PRAGMA journal_mode = WAL;');
  }

  migrateDatabase(db);
  seedDatabase(db, config);
  return db;
}

/**
 * 清理过期会话。服务启动时调用一次即可；请求过程中也会懒删除过期会话。
 *
 * @param {import('node:sqlite').DatabaseSync} db 数据库连接
 * @param {string} [nowIso] 当前时刻的 ISO 字符串
 * @returns {number} 清理的条数
 */
export function purgeExpiredSessions(db, nowIso = new Date().toISOString()) {
  const result = db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso);
  return Number(result.changes || 0);
}
