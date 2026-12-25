/**
 * 后端自动化测试（使用 Node.js 内置测试运行器，不依赖任何第三方库）。
 *
 * 运行方式（在 server 目录下）：
 *   npm test
 *
 * 测试使用内存数据库，不会触碰 server/data 里的真实数据。
 * 覆盖点：公开配置与菜单、顾客/员工身份隔离、下单金额由服务端计算、
 * 幂等下单、完整订单状态机与通知、越权访问、取消规则、考勤打卡、修改密码。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

const STAFF_PASSWORD = 'HuJia@2026';

test('胡家食堂后端：公开接口与完整业务闭环', async (t) => {
  const app = createApp({
    config: {
      dbPath: ':memory:',
      nodeEnv: 'test',
      logRequests: false,
      initialStaffPassword: STAFF_PASSWORD,
      campusName: '胡家食堂·测试店',
    },
  });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  /** 发送一次 HTTP 请求并解析统一响应结构。 */
  async function request(method, path, { token, body } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const response = await fetch(baseUrl + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { raw: text };
    }
    return { status: response.status, body: parsed };
  }

  /** 从进程内数据库里取一个菜品 id，避免把自增 id 写死在测试里。 */
  function dishIdByName(name) {
    const row = app.db.prepare('SELECT id FROM dishes WHERE name = ?').get(name);
    assert.ok(row, `数据库里应该存在菜品：${name}`);
    return row.id;
  }

  /** 取一个启用中的取餐点 id。 */
  function spotIdByIndex(index) {
    const rows = app.db
      .prepare('SELECT id FROM delivery_spots WHERE active = 1 ORDER BY sort_order ASC')
      .all();
    assert.ok(rows[index], '应该有足够的取餐点');
    return rows[index].id;
  }

  let customerToken = '';
  let customerId = 0;
  let anotherCustomerToken = '';
  let kitchenToken = '';
  let courierToken = '';
  let managerToken = '';
  let firstOrderId = 0;
  let secondOrderId = 0;
  let thirdOrderId = 0;

  try {
    await t.test('公开接口：健康检查、配置与今日菜单', async () => {
      const health = await request('GET', '/api/health');
      assert.equal(health.status, 200);
      assert.equal(health.body.ok, true);
      assert.equal(health.body.data.status, 'ok');

      const config = await request('GET', '/api/config');
      assert.equal(config.status, 200);
      assert.equal(config.body.data.campusName, '胡家食堂·测试店');
      assert.equal(config.body.data.spots.length, 5);
      assert.equal(config.body.data.features.wechatLogin, false);
      assert.equal(config.body.data.demo, null, '默认关闭演示提示，不向公众暴露员工账号');
      assert.equal(config.body.data.kitchen.isKitchen, true);
      assert.equal('secret' in config.body.data, false, '公开配置不能泄露任何密钥字段');

      const menu = await request('GET', '/api/menu');
      assert.equal(menu.status, 200);
      assert.equal(menu.body.data.dishes.length, 11);
      assert.equal(menu.body.data.categories.length, 3);
      const signature = menu.body.data.dishes.filter((dish) => dish.isSignature);
      assert.equal(signature.length, 1);
      assert.equal(signature[0].name, '宫保鸡丁套餐');
      assert.equal(signature[0].priceCents, 2600);
      assert.equal(signature[0].originalPriceCents, 2900);
    });

    await t.test('未知接口与不支持的方法返回统一错误格式', async () => {
      const missing = await request('GET', '/api/not-exist');
      assert.equal(missing.status, 404);
      assert.equal(missing.body.ok, false);
      assert.equal(missing.body.error.code, 'ROUTE_NOT_FOUND');

      const wrongMethod = await request('POST', '/api/health', { body: {} });
      assert.equal(wrongMethod.status, 405);
      assert.equal(wrongMethod.body.error.code, 'METHOD_NOT_ALLOWED');

      const unauthorized = await request('GET', '/api/customer/me');
      assert.equal(unauthorized.status, 401);
      assert.equal(unauthorized.body.error.code, 'UNAUTHORIZED');
    });

    await t.test('顾客用本机设备号登录，重复登录返回同一个账号', async () => {
      const deviceId = 'test-device-hujia-0001';
      const login = await request('POST', '/api/auth/customer/login', { body: { deviceId } });
      assert.equal(login.status, 200);
      assert.equal(login.body.ok, true);
      customerToken = login.body.data.token;
      customerId = login.body.data.user.id;
      assert.match(customerToken, /^[a-f0-9]{64}$/);
      assert.match(login.body.data.user.name, /^食客/);

      const again = await request('POST', '/api/auth/customer/login', { body: { deviceId } });
      assert.equal(again.status, 200);
      assert.equal(again.body.data.user.id, customerId);
      assert.notEqual(again.body.data.token, customerToken, '每次登录应发放新的随机令牌');

      const me = await request('GET', '/api/customer/me', { token: customerToken });
      assert.equal(me.status, 200);
      assert.equal(me.body.data.id, customerId);

      const invalid = await request('POST', '/api/auth/customer/login', { body: { deviceId: 'x' } });
      assert.equal(invalid.status, 400);
      assert.equal(invalid.body.error.code, 'INVALID_DEVICE_ID');

      const second = await request('POST', '/api/auth/customer/login', {
        body: { deviceId: 'test-device-hujia-0002' },
      });
      anotherCustomerToken = second.body.data.token;
      assert.notEqual(second.body.data.user.id, customerId);
    });

    await t.test('员工工号密码登录，顾客与员工令牌严格隔离', async () => {
      const bad = await request('POST', '/api/auth/staff/login', {
        body: { employeeNo: 'HJ1002', password: 'WrongPass123' },
      });
      assert.equal(bad.status, 401);
      assert.equal(bad.body.error.code, 'INVALID_EMPLOYEE_CREDENTIALS');

      const kitchen = await request('POST', '/api/auth/staff/login', {
        body: { employeeNo: 'hj1002', password: STAFF_PASSWORD },
      });
      assert.equal(kitchen.status, 200, '工号应大小写不敏感');
      assert.equal(kitchen.body.data.user.role, 'kitchen');
      assert.equal(kitchen.body.data.role, 'employee');
      assert.equal('password_hash' in kitchen.body.data.user, false, '响应里绝不能出现密码摘要');
      kitchenToken = kitchen.body.data.token;

      const courier = await request('POST', '/api/auth/staff/login', {
        body: { employeeNo: 'HJ1003', password: STAFF_PASSWORD },
      });
      assert.equal(courier.body.data.user.role, 'courier');
      courierToken = courier.body.data.token;

      const manager = await request('POST', '/api/auth/staff/login', {
        body: { employeeNo: 'HJ1001', password: STAFF_PASSWORD },
      });
      assert.equal(manager.body.data.user.role, 'manager');
      managerToken = manager.body.data.token;

      // 顾客令牌不能访问员工接口，员工令牌也不能访问顾客接口。
      const customerOnStaff = await request('GET', '/api/staff/overview', { token: customerToken });
      assert.equal(customerOnStaff.status, 403);
      assert.equal(customerOnStaff.body.error.code, 'EMPLOYEE_ONLY');

      const staffOnCustomer = await request('GET', '/api/customer/me', { token: kitchenToken });
      assert.equal(staffOnCustomer.status, 403);
      assert.equal(staffOnCustomer.body.error.code, 'CUSTOMER_ONLY');

      // 登录失效或伪造的令牌返回 401。
      const forged = await request('GET', '/api/staff/me', { token: 'a'.repeat(64) });
      assert.equal(forged.status, 401);
    });

    await t.test('下单校验：空订单、错误手机号、售罄菜品与非法取餐点都会被拦截', async () => {
      const spotId = spotIdByIndex(0);
      const basePayload = {
        items: [{ dishId: dishIdByName('宫保鸡丁套餐'), quantity: 1 }],
        spotId,
        contactName: '测试食客',
        contactPhone: '13800138000',
        remark: '',
      };

      const empty = await request('POST', '/api/orders', {
        token: customerToken,
        body: { ...basePayload, items: [] },
      });
      assert.equal(empty.status, 422);
      assert.equal(empty.body.error.code, 'EMPTY_ORDER');

      const badPhone = await request('POST', '/api/orders', {
        token: customerToken,
        body: { ...basePayload, contactPhone: '12345' },
      });
      assert.equal(badPhone.status, 422);
      assert.equal(badPhone.body.error.code, 'INVALID_CONTACT_PHONE');

      const badSpot = await request('POST', '/api/orders', {
        token: customerToken,
        body: { ...basePayload, spotId: 99999 },
      });
      assert.equal(badSpot.status, 422);
      assert.equal(badSpot.body.error.code, 'INVALID_SPOT');

      // 临时把“酸辣汤”设为售罄，验证服务端拦截，然后恢复。
      const soupId = dishIdByName('酸辣汤');
      app.db.prepare('UPDATE dishes SET is_sold_out = 1 WHERE id = ?').run(soupId);
      try {
        const soldOut = await request('POST', '/api/orders', {
          token: customerToken,
          body: { ...basePayload, items: [{ dishId: soupId, quantity: 1 }] },
        });
        assert.equal(soldOut.status, 409);
        assert.equal(soldOut.body.error.code, 'DISH_SOLD_OUT');

        const menu = await request('GET', '/api/menu');
        assert.equal(menu.body.data.dishes.find((dish) => dish.id === soupId).isSoldOut, true);
      } finally {
        app.db.prepare('UPDATE dishes SET is_sold_out = 0 WHERE id = ?').run(soupId);
      }
    });

    await t.test('下单成功：金额由服务端计算、重复请求幂等、写入进度与通知', async () => {
      const payload = {
        requestId: 'test-request-first-0001',
        items: [
          { dishId: dishIdByName('宫保鸡丁套餐'), quantity: 1 },
          { dishId: dishIdByName('蛋炒饭'), quantity: 2 },
          { dishId: dishIdByName('宫保鸡丁套餐'), quantity: 1 },
        ],
        spotId: spotIdByIndex(1),
        contactName: '测试食客',
        contactPhone: '13800138000',
        remark: '少辣，谢谢',
        totalCents: 1, // 故意伪造金额，服务端必须忽略。
      };

      const created = await request('POST', '/api/orders', { token: customerToken, body: payload });
      assert.equal(created.status, 201);
      assert.equal(created.body.data.idempotent, false);
      const order = created.body.data.order;
      firstOrderId = order.id;

      assert.equal(order.status, 'pending');
      assert.equal(order.statusLabel, '待接单');
      // 宫保鸡丁套餐被合并为 2 份：2600 × 2 + 300 × 2 = 5800。
      assert.equal(order.itemCount, 4);
      assert.equal(order.items.length, 2);
      assert.equal(order.itemsTotalCents, 5800);
      assert.equal(order.totalCents, 5800);
      assert.equal(order.deliveryFeeCents, 0);
      assert.equal(order.paymentLabel, '到点线下结算');
      assert.equal(order.spot.name, '2号装配车间 · 西门');
      assert.match(order.orderNo, /^HJ\d{12}$/);
      assert.equal(order.etaMinutes > 0 && order.etaMinutes <= 30, true);
      assert.equal(order.events.length, 1);
      assert.equal(order.events[0].type, 'placed');
      assert.equal(order.events[0].actorType, 'customer');
      assert.match(order.events[0].actorName, /^食客[0-9A-F]{4}$/, '进度记录里的操作人取账号昵称');
      assert.equal(order.contactName, '测试食客', '取餐联系人使用下单时填写的姓名');
      assert.equal(order.remark, '少辣，谢谢');

      // 相同的 requestId 再次提交，应返回同一张订单而不是重复下单。
      const duplicate = await request('POST', '/api/orders', { token: customerToken, body: payload });
      assert.equal(duplicate.status, 201);
      assert.equal(duplicate.body.data.idempotent, true);
      assert.equal(duplicate.body.data.order.id, firstOrderId);
      const count = app.db.prepare('SELECT COUNT(*) AS count FROM orders').get().count;
      assert.equal(count, 1, '幂等下单不应产生第二张订单');

      // 顾客只能看到自己的订单。
      const mine = await request('GET', `/api/orders/${firstOrderId}`, { token: customerToken });
      assert.equal(mine.status, 200);
      assert.equal(mine.body.data.id, firstOrderId);

      const others = await request('GET', `/api/orders/${firstOrderId}`, {
        token: anotherCustomerToken,
      });
      assert.equal(others.status, 404);
      assert.equal(others.body.error.code, 'ORDER_NOT_FOUND');

      const history = await request('GET', '/api/orders?status=active', { token: customerToken });
      assert.equal(history.status, 200);
      assert.equal(history.body.data.total, 1);
      assert.equal(history.body.data.items[0].id, firstOrderId);

      // 自己下单产生的“订单已提交”消息直接是已读状态。
      const messages = await request('GET', '/api/messages', { token: customerToken });
      assert.equal(messages.status, 200);
      assert.equal(messages.body.data.unreadCount, 0);
      assert.equal(messages.body.data.notifications.length, 1);
      assert.equal(messages.body.data.announcements.length >= 2, true);
    });

    await t.test('订单状态机：只有对应角色可以接单、配送、送达，顾客只能确认完成', async () => {
      // 顾客不能操作员工接口；后厨可以接单，但不能开始配送。
      const asCustomer = await request('POST', `/api/staff/orders/${firstOrderId}/accept`, {
        token: customerToken,
      });
      assert.equal(asCustomer.status, 403);

      const accepted = await request('POST', `/api/staff/orders/${firstOrderId}/accept`, {
        token: kitchenToken,
      });
      assert.equal(accepted.status, 200);
      assert.equal(accepted.body.data.status, 'preparing');
      assert.equal(accepted.body.data.statusLabel, '备餐中');
      assert.equal(accepted.body.data.events.length, 2);
      assert.equal(accepted.body.data.events[1].type, 'accepted');

      const repeatAccept = await request('POST', `/api/staff/orders/${firstOrderId}/accept`, {
        token: kitchenToken,
      });
      assert.equal(repeatAccept.status, 409);
      assert.equal(repeatAccept.body.error.code, 'ORDER_STATUS_CONFLICT');

      const kitchenDispatch = await request('POST', `/api/staff/orders/${firstOrderId}/dispatch`, {
        token: kitchenToken,
      });
      assert.equal(kitchenDispatch.status, 403);

      // 还没送达时，顾客不能提前点“用餐完成”。
      const tooEarly = await request('POST', `/api/orders/${firstOrderId}/complete`, {
        token: customerToken,
      });
      assert.equal(tooEarly.status, 409);
      assert.equal(tooEarly.body.error.code, 'ORDER_STATUS_CONFLICT');

      // 后厨已经接单后，顾客不能自助取消。
      const cancelAfterAccept = await request('POST', `/api/orders/${firstOrderId}/cancel`, {
        token: customerToken,
      });
      assert.equal(cancelAfterAccept.status, 409);
      assert.equal(cancelAfterAccept.body.error.code, 'ORDER_CANNOT_CANCEL');

      const dispatched = await request('POST', `/api/staff/orders/${firstOrderId}/dispatch`, {
        token: courierToken,
      });
      assert.equal(dispatched.status, 200);
      assert.equal(dispatched.body.data.status, 'delivering');
      assert.equal(dispatched.body.data.rider.name, '陈志强');
      assert.equal(dispatched.body.data.rider.id > 0, true);

      const tooEarly2 = await request('POST', `/api/orders/${firstOrderId}/complete`, {
        token: customerToken,
      });
      assert.equal(tooEarly2.status, 409);

      // 另一位配送员不能替接单骑手确认送达；店长可以。
      const otherCourierLogin = await request('POST', '/api/auth/staff/login', {
        body: { employeeNo: 'HJ1004', password: STAFF_PASSWORD },
      });
      const otherCourierToken = otherCourierLogin.body.data.token;
      const otherCourierArrive = await request('POST', `/api/staff/orders/${firstOrderId}/arrive`, {
        token: otherCourierToken,
      });
      assert.equal(otherCourierArrive.status, 403);

      const arrived = await request('POST', `/api/staff/orders/${firstOrderId}/arrive`, {
        token: courierToken,
      });
      assert.equal(arrived.status, 200);
      assert.equal(arrived.body.data.status, 'delivered');
      assert.equal(arrived.body.data.statusLabel, '已送达');
      assert.equal(arrived.body.data.etaMinutes, 0);

      const otherCustomerComplete = await request('POST', `/api/orders/${firstOrderId}/complete`, {
        token: anotherCustomerToken,
      });
      assert.equal(otherCustomerComplete.status, 404);

      const completed = await request('POST', `/api/orders/${firstOrderId}/complete`, {
        token: customerToken,
      });
      assert.equal(completed.status, 200);
      assert.equal(completed.body.data.status, 'completed');
      assert.equal(completed.body.data.statusLabel, '已完成');
      assert.equal(completed.body.data.completedAt !== null, true);
      assert.equal(completed.body.data.events.length, 5);
      assert.deepEqual(
        completed.body.data.events.map((event) => event.type),
        ['placed', 'accepted', 'dispatched', 'delivered', 'completed'],
      );

      const repeatComplete = await request('POST', `/api/orders/${firstOrderId}/complete`, {
        token: customerToken,
      });
      assert.equal(repeatComplete.status, 409);
      assert.equal(repeatComplete.body.error.code, 'ORDER_ALREADY_COMPLETED');
    });

    await t.test('消息中心：后厨接单/出发/送达分别产生一条未读，已读操作只影响自己的消息', async () => {
      const messages = await request('GET', '/api/messages', { token: customerToken });
      assert.equal(messages.status, 200);
      assert.equal(messages.body.data.unreadCount, 3, '接单、出发、送达应产生 3 条未读');
      const unread = messages.body.data.notifications.filter((item) => !item.read);
      assert.equal(unread.length, 3);
      assert.deepEqual(
        unread.map((item) => item.eventType).sort(),
        ['accepted', 'delivered', 'dispatched'],
      );
      assert.equal(unread.every((item) => item.orderId === firstOrderId), true);

      // 另一个顾客只读自己的消息，读不到也改不了别人的。
      const otherRead = await request('POST', '/api/messages/read', {
        token: anotherCustomerToken,
        body: {},
      });
      assert.equal(otherRead.body.data.updated, 0);
      const stillUnread = await request('GET', '/api/messages', { token: customerToken });
      assert.equal(stillUnread.body.data.unreadCount, 3);

      // 只把第一条通知标为已读。
      const oneId = unread[0].id;
      const readOne = await request('POST', '/api/messages/read', {
        token: customerToken,
        body: { ids: [oneId, 999999] },
      });
      assert.equal(readOne.body.data.updated, 1);
      assert.equal(readOne.body.data.unreadCount, 2);

      const readAll = await request('POST', '/api/messages/read', {
        token: customerToken,
        body: {},
      });
      assert.equal(readAll.body.data.unreadCount, 0);
      assert.equal(readAll.body.data.updated, 2);

      const overview = await request('GET', '/api/customer/overview', { token: customerToken });
      assert.equal(overview.status, 200);
      assert.equal(overview.body.data.unreadCount, 0);
      assert.equal(overview.body.data.activeTotal, 0);
    });

    await t.test('顾客可取消待接单订单，店长可取消备餐中订单并必填原因', async () => {
      const baseOrder = {
        items: [{ dishId: dishIdByName('番茄滑蛋套餐'), quantity: 1 }],
        spotId: spotIdByIndex(0),
        contactName: '测试食客',
        contactPhone: '13800138000',
      };

      const second = await request('POST', '/api/orders', {
        token: customerToken,
        body: { ...baseOrder, requestId: 'test-request-second-0002' },
      });
      assert.equal(second.status, 201);
      secondOrderId = second.body.data.order.id;
      assert.equal(second.body.data.order.totalCents, 2200);

      const cancel = await request('POST', `/api/orders/${secondOrderId}/cancel`, {
        token: anotherCustomerToken,
      });
      assert.equal(cancel.status, 404);

      const cancelled = await request('POST', `/api/orders/${secondOrderId}/cancel`, {
        token: customerToken,
      });
      assert.equal(cancelled.status, 200);
      assert.equal(cancelled.body.data.status, 'cancelled');
      assert.equal(cancelled.body.data.cancelReason, '顾客主动取消');

      const cancelAgain = await request('POST', `/api/orders/${secondOrderId}/cancel`, {
        token: customerToken,
      });
      assert.equal(cancelAgain.status, 409);

      const acceptCancelled = await request('POST', `/api/staff/orders/${secondOrderId}/accept`, {
        token: kitchenToken,
      });
      assert.equal(acceptCancelled.status, 409);

      // 第三单：后厨接单后，普通员工不能取消，店长必须填写原因。
      const third = await request('POST', '/api/orders', {
        token: customerToken,
        body: { ...baseOrder, requestId: 'test-request-third-0003' },
      });
      assert.equal(third.status, 201);
      thirdOrderId = third.body.data.order.id;

      const accepted = await request('POST', `/api/staff/orders/${thirdOrderId}/accept`, {
        token: kitchenToken,
      });
      assert.equal(accepted.status, 200);

      const staffCancel = await request('POST', `/api/staff/orders/${thirdOrderId}/cancel`, {
        token: kitchenToken,
        body: { reason: '食材售罄' },
      });
      assert.equal(staffCancel.status, 403);

      const noReason = await request('POST', `/api/staff/orders/${thirdOrderId}/cancel`, {
        token: managerToken,
        body: { reason: '   ' },
      });
      assert.equal(noReason.status, 422);
      assert.equal(noReason.body.error.code, 'INVALID_CANCEL_REASON');

      const managerCancel = await request('POST', `/api/staff/orders/${thirdOrderId}/cancel`, {
        token: managerToken,
        body: { reason: '临时设备检修，暂停供餐' },
      });
      assert.equal(managerCancel.status, 200);
      assert.equal(managerCancel.body.data.status, 'cancelled');
      assert.equal(managerCancel.body.data.cancelReason, '临时设备检修，暂停供餐');
      assert.equal(managerCancel.body.data.events.at(-1).actorName, '王秀兰');

      // 第三单里“后厨接单”产生 1 条未读，“店长取消”再产生 1 条未读，共 2 条。
      const messages = await request('GET', '/api/messages', { token: customerToken });
      assert.equal(messages.body.data.unreadCount, 2, '后厨接单与店长取消各留下一条未读通知');
      assert.equal(messages.body.data.notifications[0].title, '订单被取消');
      assert.match(messages.body.data.notifications[0].content, /临时设备检修/);
    });

    await t.test('员工工作台：订单范围筛选、概览统计与权限', async () => {
      const overview = await request('GET', '/api/staff/overview', { token: managerToken });
      assert.equal(overview.status, 200);
      assert.equal(overview.body.data.total, 3);
      assert.equal(overview.body.data.counts.completed, 1);
      assert.equal(overview.body.data.counts.cancelled, 2);
      assert.equal(overview.body.data.revenueCents, 5800);
      assert.equal(overview.body.data.pendingCount, 0);
      assert.equal(overview.body.data.todayAttendance, null);

      const active = await request('GET', '/api/staff/orders?scope=active', {
        token: kitchenToken,
      });
      assert.equal(active.status, 200);
      assert.equal(active.body.data.orders.length, 0);

      const history = await request('GET', '/api/staff/orders?scope=history', {
        token: kitchenToken,
      });
      assert.equal(history.body.data.orders.length, 3);
      assert.equal(
        history.body.data.orders.every((order) => ['completed', 'cancelled'].includes(order.status)),
        true,
      );

      const byStatus = await request('GET', '/api/staff/orders?status=completed,cancelled', {
        token: kitchenToken,
      });
      assert.equal(byStatus.body.data.orders.length, 3);

      const invalidFilter = await request('GET', '/api/staff/orders?status=whatever', {
        token: kitchenToken,
      });
      assert.equal(invalidFilter.status, 422);
      assert.equal(invalidFilter.body.error.code, 'INVALID_STATUS_FILTER');

      const customerHistory = await request('GET', '/api/orders?status=all', {
        token: customerToken,
      });
      assert.equal(customerHistory.body.data.total, 3);
      assert.equal(customerHistory.body.data.items[0].id, thirdOrderId);

      const page = await request('GET', '/api/orders?limit=2&offset=1', { token: customerToken });
      assert.equal(page.body.data.items.length, 2);
      assert.equal(page.body.data.total, 3);
    });

    await t.test('考勤打卡：必须先上班后下班，重复打卡被拒绝，历史与汇总正确', async () => {
      const early = await request('POST', '/api/staff/attendance/clock-out', { token: courierToken });
      assert.equal(early.status, 409);
      assert.equal(early.body.error.code, 'NOT_CLOCKED_IN');

      const clockIn = await request('POST', '/api/staff/attendance/clock-in', { token: courierToken });
      assert.equal(clockIn.status, 200);
      assert.equal(clockIn.body.data.isWorking, true);
      assert.equal(clockIn.body.data.clockOutAt, null);
      assert.match(clockIn.body.data.workDate, /^\d{4}-\d{2}-\d{2}$/);

      const doubleIn = await request('POST', '/api/staff/attendance/clock-in', { token: courierToken });
      assert.equal(doubleIn.status, 409);
      assert.equal(doubleIn.body.error.code, 'ALREADY_CLOCKED_IN');

      const staffMe = await request('GET', '/api/staff/me', { token: courierToken });
      assert.equal(staffMe.body.data.todayAttendance.isWorking, true);

      const clockOut = await request('POST', '/api/staff/attendance/clock-out', {
        token: courierToken,
      });
      assert.equal(clockOut.status, 200);
      assert.equal(clockOut.body.data.isWorking, false);
      assert.equal(Number.isInteger(clockOut.body.data.workMinutes), true);
      assert.equal(clockOut.body.data.workMinutes >= 0, true);

      const doubleOut = await request('POST', '/api/staff/attendance/clock-out', {
        token: courierToken,
      });
      assert.equal(doubleOut.status, 409);
      assert.equal(doubleOut.body.error.code, 'ALREADY_CLOCKED_OUT');

      // 顾客不能调用考勤接口；其他没有打卡的员工记录独立。
      const customerClock = await request('POST', '/api/staff/attendance/clock-in', {
        token: customerToken,
      });
      assert.equal(customerClock.status, 403);
      const kitchenHistory = await request('GET', '/api/staff/attendance', { token: kitchenToken });
      assert.equal(kitchenHistory.body.data.records.length, 0);
      assert.equal(kitchenHistory.body.data.today, null);

      const history = await request('GET', '/api/staff/attendance', { token: courierToken });
      assert.equal(history.status, 200);
      assert.equal(history.body.data.records.length, 1);
      assert.equal(history.body.data.records[0].statusLabel, '已下班');
      assert.equal(history.body.data.summary.totalDays, 1);
      assert.equal(history.body.data.summary.monthDays, 1);
      assert.equal(typeof history.body.data.summary.monthMinutes, 'number');
    });

    await t.test('顾客资料修改有格式校验，且不会影响其他顾客', async () => {
      const badPhone = await request('PUT', '/api/customer/me', {
        token: customerToken,
        body: { phone: '110' },
      });
      assert.equal(badPhone.status, 422);
      assert.equal(badPhone.body.error.code, 'INVALID_PHONE');

      const updated = await request('PUT', '/api/customer/me', {
        token: customerToken,
        body: { name: '张师傅', phone: '13912345678', department: '2号装配车间 · 装配二组' },
      });
      assert.equal(updated.status, 200);
      assert.equal(updated.body.data.name, '张师傅');
      assert.equal(updated.body.data.phone, '13912345678');
      assert.equal(updated.body.data.department, '2号装配车间 · 装配二组');
      assert.equal(updated.body.data.avatarText, '张');

      // 更新资料后再下单，订单里的操作人姓名应使用新昵称。
      const order = await request('POST', '/api/orders', {
        token: customerToken,
        body: {
          requestId: 'test-request-fourth-0004',
          items: [{ dishId: dishIdByName('清炒娃娃菜'), quantity: 1 }],
          spotId: spotIdByIndex(2),
          contactName: '张师傅',
          contactPhone: '13912345678',
        },
      });
      assert.equal(order.status, 201);
      assert.equal(order.body.data.order.events[0].actorName, '张师傅');
      // 清理这一单，避免影响前面已断言的统计类测试（这里在最后，实际不会影响）。
    });

    await t.test('员工修改密码：校验旧密码与强度，其他设备的旧会话会被注销', async () => {
      // 为陈志强再登录一次，得到“另一台设备”的令牌。
      const secondLogin = await request('POST', '/api/auth/staff/login', {
        body: { employeeNo: 'HJ1003', password: STAFF_PASSWORD },
      });
      assert.equal(secondLogin.status, 200);
      const secondDeviceToken = secondLogin.body.data.token;

      const wrongOld = await request('PUT', '/api/staff/password', {
        token: courierToken,
        body: { oldPassword: 'NotMyPassword1', newPassword: 'NewPass@2026' },
      });
      assert.equal(wrongOld.status, 422);
      assert.equal(wrongOld.body.error.code, 'WRONG_OLD_PASSWORD');

      const weak = await request('PUT', '/api/staff/password', {
        token: courierToken,
        body: { oldPassword: STAFF_PASSWORD, newPassword: '12345678' },
      });
      assert.equal(weak.status, 422);
      assert.equal(weak.body.error.code, 'WEAK_PASSWORD');

      const changed = await request('PUT', '/api/staff/password', {
        token: courierToken,
        body: { oldPassword: STAFF_PASSWORD, newPassword: 'NewPass@2026' },
      });
      assert.equal(changed.status, 200);
      assert.equal(changed.body.data.changed, true);

      // 当前设备的令牌仍然有效，另一台设备的旧令牌应失效。
      const currentMe = await request('GET', '/api/staff/me', { token: courierToken });
      assert.equal(currentMe.status, 200);
      const otherMe = await request('GET', '/api/staff/me', { token: secondDeviceToken });
      assert.equal(otherMe.status, 401);

      const oldLogin = await request('POST', '/api/auth/staff/login', {
        body: { employeeNo: 'HJ1003', password: STAFF_PASSWORD },
      });
      assert.equal(oldLogin.status, 401);
      const newLogin = await request('POST', '/api/auth/staff/login', {
        body: { employeeNo: 'HJ1003', password: 'NewPass@2026' },
      });
      assert.equal(newLogin.status, 200);

      // 测试结束前恢复初始密码，保持测试数据与种子数据一致。
      const restored = await request('PUT', '/api/staff/password', {
        token: courierToken,
        body: { oldPassword: 'NewPass@2026', newPassword: STAFF_PASSWORD },
      });
      assert.equal(restored.status, 200);
    });

    await t.test('员工登录失败锁定：同一工号连续失败 5 次后返回 429，其他工号不受影响', async () => {
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const failed = await request('POST', '/api/auth/staff/login', {
          body: { employeeNo: 'HJ9999', password: 'WrongPass123' },
        });
        assert.equal(failed.status, 401, `第 ${attempt} 次失败应返回 401`);
      }
      const locked = await request('POST', '/api/auth/staff/login', {
        body: { employeeNo: 'HJ9999', password: 'WrongPass123' },
      });
      assert.equal(locked.status, 429);
      assert.equal(locked.body.error.code, 'TOO_MANY_ATTEMPTS');
      assert.equal(locked.body.error.details.retryAfterSeconds > 0, true);

      // 锁定按“工号 + IP”隔离，不影响其他工号正常登录。
      const other = await request('POST', '/api/auth/staff/login', {
        body: { employeeNo: 'HJ1001', password: STAFF_PASSWORD },
      });
      assert.equal(other.status, 200);
    });

    await t.test('退出登录后令牌立即失效', async () => {
      const login = await request('POST', '/api/auth/staff/login', {
        body: { employeeNo: 'HJ1002', password: STAFF_PASSWORD },
      });
      const token = login.body.data.token;
      const before = await request('GET', '/api/staff/me', { token });
      assert.equal(before.status, 200);

      const logout = await request('POST', '/api/auth/logout', { token });
      assert.equal(logout.status, 200);
      assert.equal(logout.body.data.loggedOut, true);

      const after = await request('GET', '/api/staff/me', { token });
      assert.equal(after.status, 401);
    });
  } finally {
    await app.close();
  }
});
