/**
 * 前端冒烟测试：把真实的 miniprogram 页面逻辑跑在 Node.js 里。
 *
 * 它不是替代微信开发者工具的“真机测试”，而是上线前的一道补充防线：
 * - 启动一个使用临时数据库的真实后端（端口与小程序配置一致：3100）；
 * - 用最小实现模拟 wx.request / 本地存储 / 页面生命周期 / 弹窗；
 * - 直接加载页面 JS，按真实用户路径走一遍：点菜 → 下单 → 接单 → 配送 → 完成，
 *   以及员工登录、打卡、改密、资料编辑、消息、配送地图和个人中心。
 *
 * 运行方式（在项目根目录）：
 *   node tools/frontend-smoke.js
 * 测试结束后会自动关闭后端并清理临时数据库，不会污染正式数据。
 */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const WEB_ROOT = path.join(ROOT, 'miniprogram');
const SERVER_ROOT = path.join(ROOT, 'server');
const BASE = 'http://192.168.0.14:3100';
const DB_PATH = path.join(SERVER_ROOT, 'data', 'smoke-frontend.db');

let passed = 0;
const failures = [];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function section(name) {
  console.log('\n== ' + name + ' ==');
}

function pass(name) {
  passed += 1;
  console.log('  [PASS] ' + name);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function until(check, label, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 6000);
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await sleep(25);
  }
  throw new Error('等待超时：' + label + (lastError ? '（' + lastError.message + '）' : ''));
}

/* ----------------------------------------------------------------------------
 * 一、启动真实后端
 * ------------------------------------------------------------------------- */

function removeSmokeDb() {
  ['', '-wal', '-shm'].forEach((suffix) => {
    try {
      fs.unlinkSync(DB_PATH + suffix);
    } catch (error) {
      /* 文件本来就不存在时忽略 */
    }
  });
}

function httpJson(method, url, body, extraHeaders) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const text = body === undefined ? '' : JSON.stringify(body);
    const headers = Object.assign({ 'Content-Type': 'application/json' }, extraHeaders || {});
    if (text) headers['Content-Length'] = Buffer.byteLength(text);
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port || 80,
        path: target.pathname + target.search,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let parsed = null;
          try {
            parsed = JSON.parse(raw);
          } catch (error) {
            parsed = null;
          }
          resolve({ status: res.statusCode, body: parsed, raw });
        });
      }
    );
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('timeout')));
    req.end(text);
  });
}

async function startServer() {
  removeSmokeDb();
  const env = Object.assign({}, process.env, {
    PORT: '3100',
    HOST: '0.0.0.0',
    DB_PATH,
    PUBLIC_BASE_URL: BASE,
    DEMO_HINTS: 'true',
    NODE_NO_WARNINGS: '1',
  });
  const child = spawn(process.execPath, ['src/index.js'], {
    cwd: SERVER_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (data) => {
    logs += data.toString();
  });
  child.stderr.on('data', (data) => {
    logs += data.toString();
  });
  for (let i = 0; i < 100; i += 1) {
    try {
      const response = await httpJson('GET', BASE + '/api/health');
      if (response.status === 200) {
        return {
          child,
          logs: () => logs,
        };
      }
    } catch (error) {
      /* 服务还没起来，继续等 */
    }
    await sleep(120);
  }
  child.kill();
  throw new Error('后端没有在预期时间内启动：\n' + logs);
}

/* ----------------------------------------------------------------------------
 * 二、最小微信运行时模拟
 * ------------------------------------------------------------------------- */

const storage = new Map();
const events = { toasts: [], modals: [], navs: [], calls: [], clipboard: [], locations: [] };
const modalQueue = [];

function pushEvent(bucket, value) {
  events[bucket].push(value);
}

global.wx = {
  getStorageSync(key) {
    return storage.has(key) ? JSON.parse(storage.get(key)) : '';
  },
  setStorageSync(key, value) {
    storage.set(key, JSON.stringify(value));
  },
  removeStorageSync(key) {
    storage.delete(key);
  },
  request(options) {
    const target = new URL(options.url);
    const text = JSON.stringify(options.data === undefined ? {} : options.data);
    const headers = Object.assign({ 'Content-Type': 'application/json' }, options.header || {});
    if (options.method !== 'GET' && options.method !== 'HEAD') {
      headers['Content-Length'] = Buffer.byteLength(text);
    }
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port || 80,
        path: target.pathname + target.search,
        method: options.method || 'GET',
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let data = raw;
          try {
            data = JSON.parse(raw);
          } catch (error) {
            /* 非 JSON 响应保持字符串，交给 request.js 的错误分支处理 */
          }
          if (options.success) options.success({ statusCode: res.statusCode, data, header: res.headers });
          if (options.complete) options.complete({});
        });
      }
    );
    req.on('error', (error) => {
      if (options.fail) options.fail({ errMsg: 'request:fail ' + error.message });
      if (options.complete) options.complete({});
    });
    req.setTimeout(options.timeout || 12000, () => req.destroy(new Error('timeout')));
    req.end(options.method === 'GET' || options.method === 'HEAD' ? '' : text);
  },
  showToast(options) {
    pushEvent('toasts', options.title);
  },
  showModal(options) {
    pushEvent('modals', options.title);
    const preset = modalQueue.shift() || {};
    const response = Object.assign({ confirm: true, cancel: false, content: '食材临时售罄' }, preset);
    setImmediate(() => {
      if (options.success) options.success(response);
      if (options.complete) options.complete(response);
    });
  },
  navigateTo(options) {
    pushEvent('navs', { type: 'navigateTo', url: options.url });
    if (options.success) options.success({});
    if (options.complete) options.complete({});
  },
  redirectTo(options) {
    pushEvent('navs', { type: 'redirectTo', url: options.url });
    if (options.success) options.success({});
    if (options.complete) options.complete({});
  },
  switchTab(options) {
    pushEvent('navs', { type: 'switchTab', url: options.url });
    if (options.success) options.success({});
    if (options.complete) options.complete({});
  },
  navigateBack(options) {
    const settings = options || {};
    pushEvent('navs', { type: 'navigateBack' });
    if (settings.success) settings.success({});
    if (settings.complete) settings.complete({});
  },
  stopPullDownRefresh() {},
  vibrateShort() {},
  makePhoneCall(options) {
    pushEvent('calls', options.phoneNumber);
    if (options.success) options.success({});
    if (options.complete) options.complete({});
  },
  setClipboardData(options) {
    pushEvent('clipboard', options.data);
    if (options.success) options.success({});
    if (options.complete) options.complete({});
  },
  openLocation(options) {
    pushEvent('locations', options);
  },
  pageScrollTo() {},
  setNavigationBarTitle() {},
  getWindowInfo() {
    return { statusBarHeight: 44, windowWidth: 375, windowHeight: 812 };
  },
  getMenuButtonBoundingClientRect() {
    return { top: 48, height: 32, width: 87, left: 278, right: 365, bottom: 80 };
  },
};

let appDefinition = null;
const pageDefinitions = new Map();
let loadingPageName = '';

global.App = (definition) => {
  appDefinition = definition;
};
global.Page = (definition) => {
  pageDefinitions.set(loadingPageName, definition);
};
global.getApp = () => appDefinition;

function loadPageDefinition(name) {
  if (pageDefinitions.has(name)) return pageDefinitions.get(name);
  loadingPageName = name;
  require(path.join(WEB_ROOT, 'pages', name, name + '.js'));
  return pageDefinitions.get(name);
}

function setByPath(target, keyPath, value) {
  if (keyPath.indexOf('.') < 0 && keyPath.indexOf('[') < 0) {
    target[keyPath] = value;
    return;
  }
  const parts = keyPath.replace(/\[(\d+)\]/g, '.$1').split('.');
  let cursor = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (cursor[parts[i]] === undefined || cursor[parts[i]] === null) cursor[parts[i]] = {};
    cursor = cursor[parts[i]];
  }
  cursor[parts[parts.length - 1]] = value;
}

function createPage(name) {
  const definition = loadPageDefinition(name);
  const page = {};
  Object.keys(definition).forEach((key) => {
    if (key === 'data') {
      page.data = JSON.parse(JSON.stringify(definition.data));
    } else if (typeof definition[key] === 'function') {
      page[key] = definition[key].bind(page);
    } else {
      page[key] = definition[key];
    }
  });
  page.setData = function setData(patch, callback) {
    Object.keys(patch || {}).forEach((key) => setByPath(page.data, key, patch[key]));
    if (typeof callback === 'function') callback();
  };
  return page;
}

function closePage(page) {
  try {
    if (page && typeof page.onHide === 'function') page.onHide();
    if (page && typeof page.onUnload === 'function') page.onUnload();
  } catch (error) {
    /* 清理阶段的异常不影响断言结果 */
  }
}

function clearEvents() {
  Object.keys(events).forEach((key) => {
    events[key].length = 0;
  });
  modalQueue.length = 0;
}

function navUrlIncludes(fragment) {
  return events.navs.some((item) => item.url && item.url.indexOf(fragment) >= 0);
}

async function runStep(name, body) {
  try {
    await body();
    pass(name);
  } catch (error) {
    failures.push(name + '：' + error.message);
    console.log('  [FAIL] ' + name + ' → ' + error.message);
  }
}

/* ----------------------------------------------------------------------------
 * 三、真实业务流程
 * ------------------------------------------------------------------------- */

async function main() {
  const server = await startServer();
  let pagesToClose = [];
  try {
    require(path.join(WEB_ROOT, 'app.js'));
    const auth = require(path.join(WEB_ROOT, 'utils', 'auth.js'));
    const api = require(path.join(WEB_ROOT, 'utils', 'api.js'));
    const session = require(path.join(WEB_ROOT, 'utils', 'session.js'));
    const cart = require(path.join(WEB_ROOT, 'utils', 'cart.js'));
    const format = require(path.join(WEB_ROOT, 'utils', 'format.js'));
    const config = require(path.join(WEB_ROOT, 'config', 'index.js'));

    // 先验证电脑的局域网地址确实能访问到后端，这正是小程序要用的地址。
    const health = await httpJson('GET', BASE + '/api/health');
    assert(health.status === 200, '局域网地址健康检查失败');
    assert(config.API_BASE_URL === BASE, '小程序配置的接口地址不是 ' + BASE);
    console.log('局域网后端地址可访问：' + BASE);

    section('启动与顾客静默登录');
    appDefinition.onLaunch.call(appDefinition);
    await runStep('App.onLaunch 准备本机顾客会话与公开配置', async () => {
      await until(() => session.getCustomer() && appDefinition.globalData.config, '顾客会话或公开配置');
      assert(session.getToken('customer'), '没有顾客令牌');
      assert(appDefinition.globalData.config.campusName, '缺少园区名称');
      assert(appDefinition.globalData.statusBarHeight === 44, '自定义导航栏状态栏高度未采用');
      pass('顾客会话已建立（设备号 ' + session.getDeviceId().slice(0, 13) + '…）');
    });

    let menuPage = null;
    let signatureId = 0;
    let secondDishId = 0;
    let expectedTotalCents = 0;

    section('菜单页：展示、分类切换、加减餐盘');
    await runStep('菜单页按分类展示菜品并渲染招牌菜', async () => {
      menuPage = createPage('menu');
      pagesToClose.push(menuPage);
      menuPage.onLoad();
      menuPage.onShow();
      await until(() => !menuPage.data.loading && menuPage.data.categories.length > 0, '菜单加载');
      assert(menuPage.data.categories.length >= 3, '分类数量不足');
      assert(menuPage.data.activeDishes.length >= 2, '首个分类菜品不足');
      assert(menuPage.data.signatureDish && menuPage.data.signatureDish.isSignature, '招牌菜缺失');
      assert(menuPage.data.showHero === true, '切成套餐时没有显示招牌推荐');
      assert(menuPage.data.signatureDish.priceText.indexOf('¥') === 0, '价格没有格式化');
      signatureId = menuPage.data.signatureDish.id;
      const second = menuPage.data.activeDishes.find((dish) => dish.id !== signatureId);
      assert(second, '没有可用于测试的第二道菜');
      secondDishId = second.id;
      pass('分类 ' + menuPage.data.categories.length + ' 个，当前分类 ' + menuPage.data.activeDishes.length + ' 道菜');
    });

    await runStep('切换分类后高亮与说明同步更新', async () => {
      const other = menuPage.data.categories.find((item) => item.key !== menuPage.data.activeCategory);
      assert(other, '没有其他分类');
      menuPage.onCategoryTap({ currentTarget: { dataset: { key: other.key } } });
      assert(menuPage.data.activeCategory === other.key, '分类没有切换');
      assert(menuPage.data.activeSubtitle === other.subtitle, '分类说明没有同步');
      assert(menuPage.data.showHero === false, '非套餐分类仍显示招牌大卡');
      assert(menuPage.data.activeDishes.every((dish) => dish.category === other.key), '展示的菜品不属于当前分类');
      // 切回第一个分类
      menuPage.onCategoryTap({ currentTarget: { dataset: { key: menuPage.data.categories[0].key } } });
    });

    await runStep('点击加号后餐盘、合计与角标同步变化', async () => {
      clearEvents();
      menuPage.onCategoryTap({ currentTarget: { dataset: { key: menuPage.data.categories[0].key } } });
      menuPage.adjustDish({ currentTarget: { dataset: { id: signatureId, delta: 1 } } });
      menuPage.adjustDish({ currentTarget: { dataset: { id: signatureId, delta: 1 } } });
      menuPage.adjustDish({ currentTarget: { dataset: { id: secondDishId, delta: 1 } } });
      assert(menuPage.data.cartCount === 3, '餐盘件数应为 3，实际 ' + menuPage.data.cartCount);
      assert(menuPage.data.signatureDish.qty === 2, '招牌菜数量未显示 2');
      const menu = await api.getMenu();
      const a = menu.dishes.find((dish) => dish.id === signatureId);
      const b = menu.dishes.find((dish) => dish.id === secondDishId);
      expectedTotalCents = a.priceCents * 2 + b.priceCents;
      assert(menuPage.data.cartTotalCents === expectedTotalCents, '购物车合计与菜单价格不一致');
      assert(menuPage.data.cartTotalText === format.formatPrice(expectedTotalCents), '合计文案不正确');
      assert(events.toasts.length === 0, '正常加菜不应弹错误提示');
    });

    await runStep('减号可以移除菜品，单道菜最多 20 份', async () => {
      clearEvents();
      menuPage.adjustDish({ currentTarget: { dataset: { id: signatureId, delta: -1 } } });
      assert(menuPage.data.signatureDish.qty === 1, '减号未生效');
      menuPage.adjustDish({ currentTarget: { dataset: { id: secondDishId, delta: -1 } } });
      assert(menuPage.data.cartCount === 1, '移除后件数未减少');
      for (let i = 0; i < config.CART_MAX_PER_DISH + 2; i += 1) {
        menuPage.adjustDish({ currentTarget: { dataset: { id: signatureId, delta: 1 } } });
      }
      assert(menuPage.data.signatureDish.qty === config.CART_MAX_PER_DISH, '单道菜上限未限制在 ' + config.CART_MAX_PER_DISH);
      assert(events.toasts.some((text) => String(text).indexOf('最多') >= 0), '达到上限后没有提示');
    });

    await runStep('菜品数量全部减完时角标与合计归零', async () => {
      for (let i = 0; i < config.CART_MAX_PER_DISH; i += 1) {
        menuPage.adjustDish({ currentTarget: { dataset: { id: signatureId, delta: -1 } } });
      }
      assert(menuPage.data.cartCount === 0 && menuPage.data.cartTotalText === '¥0', '清空后合计没有归零');
      assert(menuPage.data.signatureDish.qty === 0, '招牌菜数量没有归零');
      cart.clear();
    });

    section('个人资料与“我的”页面');
    await runStep('个人资料校验手机号并能保存', async () => {
      clearEvents();
      const page = createPage('profile');
      pagesToClose.push(page);
      await page.loadProfile(false);
      assert(page.data.user && !page.data.loading, '资料未加载');
      page.onPhoneInput({ detail: { value: '12345' } });
      await page.saveProfile();
      assert(events.toasts.some((text) => text.indexOf('11 位手机号') >= 0), '错误手机号没有被拦截');
      page.onNameInput({ detail: { value: '测试顾客小胡' } });
      page.onPhoneInput({ detail: { value: '13800138000' } });
      page.onDepartmentInput({ detail: { value: '装配一车间' } });
      assert(page.data.dirty === true, '修改后未标记 dirty');
      await page.saveProfile();
      assert(page.data.user.name === '测试顾客小胡', '保存后昵称没有更新');
      assert(page.data.user.phone === '13800138000', '保存后手机号没有更新');
      assert(page.data.dirty === false, '保存后 dirty 未清除');
      assert(session.getCustomer().user.name === '测试顾客小胡', '本地顾客资料未同步');
      closePage(page);
    });

    await runStep('“我的”聚合账户、订单、未读数', async () => {
      const page = createPage('mine');
      pagesToClose.push(page);
      page.onLoad();
      page.onShow();
      await until(() => !page.data.loading && page.data.user && page.data.user.name, '我的页面加载');
      assert(page.data.userInitial === '测', '头像文字没有取昵称首字');
      assert(page.data.phoneText === '138****8000', '手机号脱敏格式不正确：' + page.data.phoneText);
      assert(page.data.version, '缺少版本信息');
      assert(page.data.faqs.length >= 3, '帮助内容缺失');
      page.openSheet({ currentTarget: { dataset: { type: 'help' } } });
      assert(page.data.showSheet === true && page.data.sheetType === 'help', '帮助弹层没有打开');
      page.closeSheet();
      assert(page.data.showSheet === false, '帮助弹层没有关闭');
      closePage(page);
    });

    section('确认订单与下单');
    const orderIds = [];
    await runStep('确认订单页校验表单、提交订单并清理餐盘', async () => {
      clearEvents();
      const menu = await api.getMenu();
      const a = menu.dishes.find((dish) => dish.id === signatureId);
      const b = menu.dishes.find((dish) => dish.id === secondDishId);
      cart.clear();
      cart.adjust(signatureId, 1);
      cart.adjust(secondDishId, 1);
      const page = createPage('order-confirm');
      pagesToClose.push(page);
      page.onLoad();
      await until(() => !page.data.loading, '确认页加载');
      assert(page.data.entries.length === 2, '确认页菜品条目数不正确');
      assert(page.data.totalText === format.formatPrice(a.priceCents + b.priceCents), '确认页合计不正确');
      assert(page.data.contactName === '测试顾客小胡', '没有带入已保存的取餐人姓名');
      assert(page.data.spots.length >= 2, '取餐点不足');
      page.onSpotChange({ currentTarget: { dataset: { id: page.data.spots[0].id } } });
      page.onRemarkInput({ detail: { value: '少辣，放到 1 号门取餐架'.repeat(10) } });
      assert(page.data.remarkLength > 100, '备注长度统计有误');
      await page.submitOrder();
      assert(events.toasts.some((text) => text.indexOf('备注最多') >= 0), '超长备注没有被拦截');
      page.onRemarkInput({ detail: { value: '少辣，放到 1 号门取餐架' } });
      await page.submitOrder();
      await until(() => navUrlIncludes('/pages/order-detail/order-detail?id='), '跳转订单详情');
      const nav = events.navs.find((item) => item.type === 'redirectTo');
      const orderId = Number(new URL('http://x' + nav.url).searchParams.get('id'));
      assert(orderId > 0, '订单 id 不正确');
      assert(JSON.stringify(cart.read()) === '{}', '下单成功后餐盘没有清空');
      assert(page.data.submitting === false, '提交后按钮没有解锁');
      orderIds.push(orderId);
      closePage(page);
      pass('订单 #' + orderId + ' 创建成功');
    });

    await runStep('订单详情页展示进度、倒计时与支付说明', async () => {
      const page = createPage('order-detail');
      pagesToClose.push(page);
      page.onLoad({ id: String(orderIds[0]), justPlaced: '1' });
      await until(() => !page.data.loading && page.data.order, '订单详情加载');
      assert(page.data.order.status === 'pending', '新订单状态应为待接单');
      assert(page.data.order.statusLabel === '待接单', '状态文案不正确');
      assert(page.data.order.items.length === 2, '订单明细数量不正确');
      assert(page.data.order.events.length >= 1, '订单时间线为空');
      assert(page.data.showProgress === true, '待接单订单应显示进度');
      assert(page.data.showPlacedTip === true, '刚下单提示未显示');
      page.onHide();
    });

    section('员工登录、身份隔离与考勤');
    let staffPage = null;
    let initialPassword = '';
    await runStep('员工页展示演示账号，工号登录后进入工作台', async () => {
      clearEvents();
      staffPage = createPage('staff');
      pagesToClose.push(staffPage);
      staffPage.onLoad();
      staffPage.onShow();
      await until(() => staffPage.data.demoStaff.length >= 1, '演示账号加载');
      assert(staffPage.data.loggedIn === false, '未登录时不应进入工作台');
      const managerIndex = staffPage.data.demoStaff.findIndex((item) => item.role === 'manager');
      assert(managerIndex >= 0, '缺少店长演示账号');
      staffPage.fillDemo({ currentTarget: { dataset: { index: managerIndex } } });
      assert(staffPage.data.employeeNo && staffPage.data.password, '填充演示账号失败');
      initialPassword = staffPage.data.password;
      const customerBefore = session.getToken('customer');
      await staffPage.submitLogin();
      await until(() => staffPage.data.loggedIn && !staffPage.data.pageLoading && staffPage.data.tiles.length === 4, '工作台加载');
      assert(staffPage.data.staff.role === 'manager', '登录角色不正确');
      assert(staffPage.data.employeeNo === '' && staffPage.data.password === '', '登录后表单未清空');
      assert(staffPage.data.attendanceState === 'none', '新员工今日初始考勤状态应为未打卡');
      assert(staffPage.data.tiles.reduce((sum, tile) => sum + tile.count, 0) >= 1, '工作台待办数量应至少包含刚下的订单');
      assert(session.getToken('customer') === customerBefore, '员工登录不应改变顾客会话');
      assert(session.getToken('staff'), '缺少员工令牌');
    });

    await runStep('工作台点击上班打卡后状态变为工作中', async () => {
      clearEvents();
      modalQueue.push({ confirm: true });
      await staffPage.onClockTap();
      await until(() => staffPage.data.attendanceState === 'working', '上班打卡');
      assert(staffPage.data.attendance && staffPage.data.attendance.clockInText, '缺少上班时间展示');
      assert(staffPage.data.clockBusy === false, '打卡后按钮未解锁');
      assert(events.toasts.some((text) => text.indexOf('上班打卡成功') >= 0), '缺少上班打卡成功提示');
    });

    await runStep('考勤页汇总与下班打卡闭环', async () => {
      clearEvents();
      const page = createPage('staff-attendance');
      pagesToClose.push(page);
      page.onLoad();
      page.onShow();
      await until(() => page.data.hasLoaded === true && page.data.loading === false, '考勤页加载');
      assert(page.data.todayState === 'out', '考勤页应显示工作中，实际 ' + page.data.todayState);
      assert(page.data.today && page.data.today.isWorking === true, '今日考勤记录应为工作中');
      assert(page.data.records.length === 1, '今日考勤记录应有 1 条');
      assert(page.data.summary.monthDays >= 1, '本月出勤天数统计不正确');
      modalQueue.push({ confirm: true });
      await page.onPunch();
      await until(() => page.data.todayState === 'done' && page.data.clocking === false, '下班打卡');
      assert(page.data.records[0].clockOutText, '缺少下班时间展示');
      assert(page.data.records[0].workMinutesText && page.data.records[0].workMinutesText !== '—', '缺少工作时长展示');
      assert(events.toasts.some((text) => text.indexOf('下班打卡成功') >= 0), '缺少下班打卡成功提示');
      clearEvents();
      await page.onPunch();
      assert(events.toasts.some((text) => text.indexOf('已经完成上下班打卡') >= 0), '重复下班打卡未提示');
      closePage(page);
      await staffPage.loadWorkbench(true);
      assert(staffPage.data.attendanceState === 'done', '工作台考勤状态未同步为已完成');
    });

    section('员工订单处理与配送地图');
    let staffOrdersPage = null;
    await runStep('员工订单页登录态校验、按页签加载订单', async () => {
      clearEvents();
      staffOrdersPage = createPage('staff-orders');
      pagesToClose.push(staffOrdersPage);
      staffOrdersPage.onLoad({ filter: 'pending' });
      staffOrdersPage.onShow();
      await until(() => staffOrdersPage.data.hasLoaded && !staffOrdersPage.data.loading, '员工订单列表加载');
      assert(staffOrdersPage.data.activeTab === 'pending', '初始页签不正确');
      assert(staffOrdersPage.data.orders.length === 1, '待接单页签应只有 1 单');
      const order = staffOrdersPage.data.orders[0];
      assert(order.id === orderIds[0], '员工订单页看到的订单不是刚下的订单');
      assert(order.canAccept === true, '店长应看到接单按钮');
      assert(staffOrdersPage.data.staffRoleLabel === '店长', '员工角色文案不正确');
    });

    await runStep('店长接单 → 订单进入备餐中', async () => {
      clearEvents();
      modalQueue.push({ confirm: true });
      await staffOrdersPage.onPrimaryAction({ currentTarget: { dataset: { id: orderIds[0], action: 'accept' } } });
      await until(() => staffOrdersPage.data.orders.length === 0 && !staffOrdersPage.data.actingId, '接单后从待接单页签移除');
      assert(events.toasts.some((text) => text.indexOf('已接单') >= 0), '缺少接单成功提示');
      // 切到备餐中页签
      staffOrdersPage.onTabTap({ currentTarget: { dataset: { key: 'preparing' } } });
      await until(() => staffOrdersPage.data.hasLoaded && staffOrdersPage.data.activeTab === 'preparing', '备餐中页签加载');
      assert(staffOrdersPage.data.orders.length === 1 && staffOrdersPage.data.orders[0].canDispatch === true, '店长应可在备餐中订单上开始配送');
    });

    await runStep('开始配送后配送页展示地图标记、骑手与倒计时', async () => {
      clearEvents();
      modalQueue.push({ confirm: true });
      await staffOrdersPage.onPrimaryAction({ currentTarget: { dataset: { id: orderIds[0], action: 'dispatch' } } });
      await until(() => staffOrdersPage.data.orders.length === 0 && !staffOrdersPage.data.actingId, '开始配送后从备餐中页签移除');
      const page = createPage('delivery');
      pagesToClose.push(page);
      page.onLoad();
      page.onShow();
      await until(() => !page.data.loading && page.data.hasOrders && page.data.selectedOrder, '配送页加载');
      assert(page.data.selectedOrder.id === orderIds[0], '配送页选中的订单不正确');
      assert(page.data.selectedOrder.status === 'delivering', '配送页订单应为配送中');
      assert(page.data.mapReady === true, '地图标记未生成');
      assert(page.data.map.markers.length === 3, '配送中应显示后厨、取餐点、骑手 3 个标记');
      assert(page.data.mapLegendRider === true, '配送中应显示骑手图例');
      assert(page.data.selectedOrder.rider && page.data.selectedOrder.rider.name, '配送页缺少骑手信息');
      assert(page.data.selectedOrder.etaText, '缺少预计送达倒计时文案');
      assert(page.data.mapCanNavigate === true, '缺少导航按钮状态');
      const before = events.locations.length;
      page.openNavigation();
      assert(events.locations.length === before + 1, '点击导航没有调用 wx.openLocation');
      assert(events.locations[events.locations.length - 1].latitude, '导航坐标缺失');
      const beforeCalls = events.calls.length;
      page.callRider();
      assert(events.calls.length === beforeCalls + 1, '拨打骑手电话没有调用 wx.makePhoneCall');
      page.copyAddress();
      assert(events.clipboard.length >= 1 && events.clipboard[0].indexOf(page.data.selectedOrder.spot.name) >= 0, '复制取餐点地址失败');
      closePage(page);
    });

    await runStep('店长确认送达 → 顾客订单页显示待确认并收到通知', async () => {
      clearEvents();
      staffOrdersPage.onTabTap({ currentTarget: { dataset: { key: 'delivering' } } });
      await until(() => staffOrdersPage.data.hasLoaded && staffOrdersPage.data.activeTab === 'delivering', '配送中页签加载');
      assert(staffOrdersPage.data.orders.length === 1 && staffOrdersPage.data.orders[0].canArrive === true, '店长应能确认送达');
      modalQueue.push({ confirm: true });
      await staffOrdersPage.onPrimaryAction({ currentTarget: { dataset: { id: orderIds[0], action: 'arrive' } } });
      await until(() => staffOrdersPage.data.orders.length === 0 && !staffOrdersPage.data.actingId, '确认送达后从配送中页签移除');

      const detail = createPage('order-detail');
      pagesToClose.push(detail);
      detail.onLoad({ id: String(orderIds[0]) });
      detail.onShow();
      await until(() => detail.data.order && detail.data.order.status === 'delivered', '顾客订单页刷新为已送达');
      assert(detail.data.showDeliveredReminder === true, '已送达提醒未显示');
      assert(detail.data.showEta === false, '已送达后不应继续显示预计等待');
      closePage(detail);

      const messages = createPage('messages');
      pagesToClose.push(messages);
      messages.onLoad();
      messages.onShow();
      await until(() => !messages.data.loading && messages.data.notifications.length >= 1, '消息中心加载');
      assert(messages.data.unreadCount >= 1, '送达通知应产生未读消息');
      assert(messages.data.notifications.some((item) => item.eventType === 'delivered'), '缺少送达通知');
      assert(messages.data.announcements.length >= 1, '缺少食堂公告');
      clearEvents();
      const firstUnreadIndex = messages.data.notifications.findIndex((item) => !item.read);
      assert(firstUnreadIndex >= 0, '没有未读订单通知');
      const unreadBefore = messages.data.unreadCount;
      messages.onNotificationTap({ currentTarget: { dataset: { index: firstUnreadIndex } } });
      assert(messages.data.unreadCount === unreadBefore - 1, '点击通知后未读数没有减少');
      assert(events.navs.some((item) => item.url && item.url.indexOf('/pages/order-detail/order-detail') >= 0), '点击通知没有跳转订单详情');
      await sleep(60);
      closePage(messages);
    });

    await runStep('顾客确认用餐完成 → 订单归档并停止轮询', async () => {
      clearEvents();
      const detail = createPage('order-detail');
      pagesToClose.push(detail);
      detail.onLoad({ id: String(orderIds[0]) });
      detail.onShow();
      await until(() => detail.data.order && detail.data.order.status === 'delivered', '订单详情刷新');
      modalQueue.push({ confirm: true });
      await detail.completeOrder();
      await until(() => detail.data.order && detail.data.order.status === 'completed', '确认完成');
      assert(detail.data.order.statusLabel === '已完成', '状态文案不正确');
      assert(detail.data.showProgress === true, '已完成订单仍应显示完成进度');
      assert(detail.data.showDeliveredReminder === false, '完成后仍显示待确认提醒');
      assert(detail.__refreshTimer === null || detail.__refreshTimer === undefined, '完成后没有停止自动刷新');
      closePage(detail);
    });

    await runStep('再来一单只重置餐盘，不再自动下单', async () => {
      clearEvents();
      const detail = createPage('order-detail');
      pagesToClose.push(detail);
      detail.onLoad({ id: String(orderIds[0]) });
      await until(() => detail.data.order, '订单加载');
      detail.reorder();
      assert(navUrlIncludes('/pages/menu/menu'), '再来一单没有切回菜单');
      assert(cart.buildView(cart.read(), (await api.getMenu()).dishes).count === 2, '再来一单后餐盘数量应为 2');
      closePage(detail);
    });

    section('订单历史与取消订单');
    await runStep('订单历史页展示已完成订单', async () => {
      cart.clear();
      const page = createPage('order-history');
      pagesToClose.push(page);
      page.onLoad();
      page.onShow();
      await until(() => !page.data.loading && page.data.orders.length >= 1, '历史订单加载');
      assert(page.data.orders.length >= 1, '已完成订单没有出现在历史里');
      const record = page.data.orders.find((item) => item.id === orderIds[0]);
      assert(record, '历史列表缺少刚完成的订单');
      assert(record.status === 'completed' || record.statusLabel === '已完成', '历史订单状态不正确');
      page.onTabChange({ currentTarget: { dataset: { key: 'all' } } });
      closePage(page);
    });

    await runStep('再下一单后顾客可取消待接单订单，员工可取消备餐中订单', async () => {
      clearEvents();
      // 第二单：顾客自己取消
      const menu = await api.getMenu();
      cart.clear();
      cart.adjust(signatureId, 1);
      cart.adjust(secondDishId, 1);
      const confirmPage = createPage('order-confirm');
      pagesToClose.push(confirmPage);
      confirmPage.onLoad();
      await until(() => !confirmPage.data.loading, '确认页加载');
      confirmPage.onSpotChange({ currentTarget: { dataset: { id: confirmPage.data.spots[0].id } } });
      confirmPage.onNameInput({ detail: { value: '测试顾客小胡' } });
      confirmPage.onPhoneInput({ detail: { value: '13800138000' } });
      await confirmPage.submitOrder();
      await until(() => events.navs.some((item) => item.type === 'redirectTo'), '第二单下单');
      const secondNav = events.navs.find((item) => item.type === 'redirectTo');
      const secondId = Number(new URL('http://x' + secondNav.url).searchParams.get('id'));
      orderIds.push(secondId);
      closePage(confirmPage);

      const detail = createPage('order-detail');
      pagesToClose.push(detail);
      detail.onLoad({ id: String(secondId) });
      detail.onShow();
      await until(() => detail.data.order && detail.data.order.status === 'pending', '第二单详情加载');
      clearEvents();
      modalQueue.push({ confirm: true });
      await detail.cancelOrder();
      await until(() => detail.data.order && detail.data.order.status === 'cancelled', '顾客取消订单');
      assert(detail.data.order.cancelReason && detail.data.order.cancelReason.length > 0, '取消后缺少原因说明');
      assert(detail.data.order.statusSubline && detail.data.order.statusSubline.indexOf('取消') >= 0, '取消后状态说明不正确');
      closePage(detail);

      // 第三单：员工取消备餐中订单（必须填写原因）
      events.navs.length = 0;
      cart.clear();
      cart.adjust(signatureId, 1);
      const third = createPage('order-confirm');
      pagesToClose.push(third);
      third.onLoad();
      await until(() => !third.data.loading, '第三单确认页加载');
      third.onSpotChange({ currentTarget: { dataset: { id: third.data.spots[0].id } } });
      third.onNameInput({ detail: { value: '测试顾客小胡' } });
      third.onPhoneInput({ detail: { value: '13800138000' } });
      await third.submitOrder();
      await until(() => events.navs.some((item) => item.type === 'redirectTo'), '第三单下单');
      const thirdNav = events.navs.find((item) => item.type === 'redirectTo');
      const thirdId = Number(new URL('http://x' + thirdNav.url).searchParams.get('id'));
      orderIds.push(thirdId);
      closePage(third);

      staffOrdersPage.onTabTap({ currentTarget: { dataset: { key: 'pending' } } });
      await until(() => staffOrdersPage.data.hasLoaded && staffOrdersPage.data.orders.some((item) => item.id === thirdId), '第三单待接单页签');
      clearEvents();
      modalQueue.push({ confirm: true });
      await staffOrdersPage.onPrimaryAction({ currentTarget: { dataset: { id: thirdId, action: 'accept' } } });
      await until(() => staffOrdersPage.data.actingId === 0 && !staffOrdersPage.data.orders.some((item) => item.id === thirdId), '第三单接单');
      staffOrdersPage.onTabTap({ currentTarget: { dataset: { key: 'preparing' } } });
      await until(() => staffOrdersPage.data.hasLoaded && staffOrdersPage.data.orders.some((item) => item.id === thirdId), '第三单备餐中');
      clearEvents();
      modalQueue.push({ confirm: true, content: '设备临时检修，暂停出餐' });
      await staffOrdersPage.onCancelTap({ currentTarget: { dataset: { id: thirdId } } });
      await until(() => staffOrdersPage.data.actingId === 0 && !staffOrdersPage.data.orders.some((item) => item.id === thirdId), '员工取消第三单');
      assert(events.toasts.some((text) => text.indexOf('订单已取消') >= 0), '员工取消订单后缺少成功提示');
      const check = await api.getOrder(thirdId);
      assert(check.status === 'cancelled' && check.cancelReason === '设备临时检修，暂停出餐', '员工取消原因没有写入订单');
    });

    section('员工修改密码与退出登录');
    await runStep('员工修改密码校验并成功，退出后回到未登录形态', async () => {
      clearEvents();
      const newPassword = initialPassword === 'HuJia@2027' ? 'HuJia@2027x' : 'HuJia@2027';
      const page = createPage('staff-password');
      pagesToClose.push(page);
      page.onShow();
      assert(typeof page.data.newRuleLength === 'boolean', '密码页数据未初始化');
      // 直接调用提交方法验证后端错误提示与成功路径
      page.setData({ oldPassword: 'wrong-pass-1', newPassword, confirmPassword: newPassword });
      await page.onSubmit();
      assert(page.data.submitting === false, '旧密码错误后提交按钮未解锁');
      assert(page.data.oldError && page.data.oldError.length > 0, '旧密码错误没有写入 oldError：' + page.data.oldError);
      clearEvents();
      page.setData({ oldPassword: initialPassword, newPassword, confirmPassword: newPassword });
      modalQueue.push({ confirm: true });
      await page.onSubmit();
      await until(() => events.navs.some((item) => item.type === 'navigateBack'), '改密成功后返回');
      assert(page.data.oldPassword === '' && page.data.newPassword === '' && page.data.confirmPassword === '', '改密成功后没有清空密码');
      closePage(page);

      // 使用旧密码应当失败，新密码成功
      let oldFailed = false;
      try {
        await auth.loginStaff('HJ1001', initialPassword);
      } catch (error) {
        oldFailed = true;
      }
      assert(oldFailed, '旧密码修改后仍能登录');
      await auth.loginStaff('HJ1001', newPassword);
      // 改回原密码，保证测试结束后演示账号仍为文档中的初始密码
      await api.changeStaffPassword({ oldPassword: newPassword, newPassword: initialPassword });
      await auth.loginStaff('HJ1001', initialPassword);
      assert(auth.getStaffUser().employeeNo === 'HJ1001', '修改回初始密码失败');
      clearEvents();
      modalQueue.push({ confirm: true });
      await staffPage.onLogout();
      assert(staffPage.data.loggedIn === false, '退出后仍是登录状态');
      assert(staffPage.data.staff === null, '退出后员工信息未清空');
      assert(!session.getToken('staff'), '退出后员工令牌未清除');
      assert(session.getToken('customer'), '退出员工账号不应清除顾客会话');
      staffPage.onHide();
    });

    await runStep('员工登录失败提示与员工页错误隔离', async () => {
      clearEvents();
      clearEvents();
      const attemptsBefore = Object.keys(session.getCustomer() || {}).length;
      assert(attemptsBefore > 0, '顾客会话异常');
      const staff = createPage('staff');
      pagesToClose.push(staff);
      staff.onLoad();
      staff.onShow();
      await until(() => !staff.data.loggedIn, '员工页回到未登录形态');
      staff.onLoginInput({ currentTarget: { dataset: { field: 'employeeNo' } }, detail: { value: 'HJ1001' } });
      staff.onLoginInput({ currentTarget: { dataset: { field: 'password' } }, detail: { value: 'bad-password' } });
      await staff.submitLogin();
      assert(staff.data.loggedIn === false, '错误密码却登录成功');
      assert(staff.data.loginError && staff.data.loginError.length > 0, '错误密码没有显示错误提示');
      staff.onLoginInput({ currentTarget: { dataset: { field: 'employeeNo' } }, detail: { value: '' } });
      await staff.submitLogin();
      assert(staff.data.loginError.indexOf('工号') >= 0, '空工号提示不正确');
      closePage(staff);
    });

    section('公共导航与“员工专用”隔离提示');
    await runStep('顾客端不会因为点员工入口而获得员工权限', async () => {
      const mine = createPage('mine');
      pagesToClose.push(mine);
      mine.onLoad();
      await until(() => !mine.data.loading, '我的页面加载');
      clearEvents();
      mine.goStaff();
      assert(events.navs.length === 1 && events.navs[0].type === 'switchTab' && events.navs[0].url === '/pages/staff/staff', '员工入口没有切到员工专用页');
      assert(!session.getToken('staff'), '顾客端不应持有员工令牌');
      closePage(mine);
    });

    section('结果汇总');
    console.log('\n已通过步骤断言：' + passed + ' 项');
    if (failures.length) {
      console.log('失败 ' + failures.length + ' 项：');
      failures.forEach((item) => console.log('  - ' + item));
      process.exitCode = 1;
    } else {
      console.log('全部前端冒烟步骤通过。');
    }
  } finally {
    pagesToClose.forEach(closePage);
    try {
      server.child.kill();
    } catch (error) {
      /* 忽略结束进程时的异常 */
    }
    await sleep(300);
    removeSmokeDb();
  }
}

main().catch((error) => {
  console.error('\n冒烟测试运行异常：', error);
  process.exitCode = 1;
});
