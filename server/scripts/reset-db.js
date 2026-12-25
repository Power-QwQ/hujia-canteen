/**
 * 重置数据库脚本（危险操作，会删除全部订单、账号和考勤记录）。
 *
 * 仅在开发、演示前需要恢复初始数据时使用。脚本会先打印将被删除的数据库文件，
 * 生产环境（NODE_ENV=production）默认拒绝执行，必须额外加 --force 参数。
 *
 * 用法（在 server 目录下）：
 *   npm run reset-db
 */

import fs from 'node:fs';
import path from 'node:path';
import { createConfig, loadEnvFile, SERVER_ROOT } from '../src/config.js';
import { openDatabase } from '../src/db.js';

loadEnvFile();
const config = createConfig({ nodeEnv: process.env.NODE_ENV || 'development' });

if (process.env.NODE_ENV === 'production' && !process.argv.includes('--force')) {
  console.error('当前 NODE_ENV=production，为防止误删真实数据已拒绝执行。确实需要重置请加 --force。');
  process.exit(1);
}

if (config.dbPath === ':memory:') {
  console.log('当前使用内存数据库，无需重置。');
  process.exit(0);
}

// 双重检查：只允许删除 server/data 目录下的文件，避免 DB_PATH 配错导致误删其他文件。
const dataDir = path.resolve(SERVER_ROOT, 'data');
const target = path.resolve(config.dbPath);
if (path.dirname(target) !== dataDir) {
  console.error(`为安全起见，reset-db 只允许删除 ${dataDir} 下的数据库文件，当前目标是 ${target}。`);
  process.exit(1);
}

console.log('即将删除以下数据库文件（以及对应的 WAL/SHM 日志）：');
console.log(`  ${target}`);
for (const suffix of ['', '-wal', '-shm']) {
  const file = `${target}${suffix}`;
  if (fs.existsSync(file)) {
    fs.rmSync(file);
    console.log(`  已删除 ${path.basename(file)}`);
  }
}

const db = openDatabase(config);
db.close();
console.log('数据库已重置为初始演示数据。');
