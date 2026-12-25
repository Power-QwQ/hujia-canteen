/**
 * 服务入口：读取 .env、启动 HTTP 服务、打印本机与局域网访问地址。
 *
 * 运行方式：
 *   npm start      // 正式启动
 *   npm run dev    // 修改代码后自动重启（Node 22.5+）
 *
 * 手机与小程序的访问地址由 server/.env 的 PUBLIC_BASE_URL 决定，
 * 默认已经填好本机的无线局域网地址 http://192.168.0.14:3100。
 * 如果换了 Wi-Fi 或 IP 变化，请同步修改 .env 与 miniprogram/config/env.js。
 */

import os from 'node:os';
import { createApp } from './app.js';
import { loadEnvFile, SERVER_ROOT } from './config.js';
import { isWechatLoginEnabled } from './config.js';

loadEnvFile();

const app = createApp();
const { server, config } = app;

/** 列出本机所有非回环 IPv4 地址，方便确认手机应该访问哪个地址。 */
function listLanAddresses() {
  const result = [];
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal) result.push(entry.address);
    }
  }
  return result;
}

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(
      `[启动失败] 端口 ${config.port} 已被占用。可以关闭占用该端口的程序，或在 server/.env 中把 PORT 改成其他端口。`,
    );
  } else {
    console.error('[启动失败]', error.message);
  }
  process.exitCode = 1;
});

server.listen(config.port, config.host, () => {
  const lanAddresses = listLanAddresses();
  console.log('');
  console.log('  胡家食堂后端服务已启动');
  console.log(`  配置的门店：${config.campusName}`);
  console.log(`  小程序访问地址：${config.publicBaseUrl}`);
  console.log(`  健康检查：${config.publicBaseUrl}/api/health`);
  console.log(`  本机监听：http://127.0.0.1:${config.port}`);
  if (lanAddresses.length > 0) {
    console.log(`  本机局域网地址：${lanAddresses.map((ip) => `http://${ip}:${config.port}`).join('  ')}`);
  }
  const expectedHost = (() => {
    try {
      return new URL(config.publicBaseUrl).hostname;
    } catch {
      return '';
    }
  })();
  if (expectedHost && expectedHost !== '127.0.0.1' && expectedHost !== 'localhost' && !lanAddresses.includes(expectedHost)) {
    console.warn(
      `  [注意] ${config.publicBaseUrl} 里的 IP 不在本机当前网卡地址中，请检查 Wi-Fi 是否变化，并同步修改 .env 与小程序配置。`,
    );
  }
  console.log(
    `  微信登录：${isWechatLoginEnabled(config) ? '已启用' : '未配置（小程序使用本机体验账号登录）'}`,
  );
  console.log('');
});

/** 优雅退出：收到 Ctrl+C 或进程终止信号时先停止接收新请求，再关闭数据库。 */
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n收到 ${signal}，正在关闭服务...`);
  await app.close();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
