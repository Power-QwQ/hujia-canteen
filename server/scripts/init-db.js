/**
 * 初始化数据库脚本：建表、执行迁移，并在空库时写入演示数据。
 *
 * 用法（在 server 目录下）：
 *   npm run init-db
 *
 * 重复运行是安全的：已有的表和已有数据不会被删除。
 */

import { createConfig, loadEnvFile } from '../src/config.js';
import { openDatabase } from '../src/db.js';

loadEnvFile();
const config = createConfig({ nodeEnv: process.env.NODE_ENV || 'development' });
const db = openDatabase(config);

const counts = {
  员工: db.prepare('SELECT COUNT(*) AS count FROM employees').get().count,
  菜品: db.prepare('SELECT COUNT(*) AS count FROM dishes').get().count,
  取餐点: db.prepare('SELECT COUNT(*) AS count FROM delivery_spots').get().count,
  公告: db.prepare('SELECT COUNT(*) AS count FROM announcements').get().count,
};

console.log(`数据库位置：${config.dbPath}`);
console.table(counts);
console.log('数据库初始化完成。现在可以运行 npm start 启动服务，或 npm test 运行自动化测试。');

db.close();
