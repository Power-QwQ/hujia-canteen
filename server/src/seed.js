/**
 * 首次建库时写入的演示数据。
 *
 * 把“菜品、取餐点、员工、公告”放在同一个文件中，方便以后统一修改。
 * 修改已有数据库的菜品/取餐点不会自动生效（避免覆盖运营中的真实数据）；
 * 需要重新初始化演示数据时运行 `npm run reset-db`。
 */

import { hashPassword } from './security.js';
import { addDays, businessDate } from './time.js';

/** 菜品演示数据。价格一律用“分”存储，避免浮点误差。 */
export const SEED_DISHES = [
  {
    name: '宫保鸡丁套餐',
    description: '鸡丁滑嫩、花生酥脆，微辣回甜；配米饭和今日例汤。',
    priceCents: 2600,
    originalPriceCents: 2900,
    category: 'set',
    image: '/assets/dishes/kungpao.jpg',
    tags: ['招牌', '微辣', '含米饭例汤'],
    isSignature: true,
    sortOrder: 1,
  },
  {
    name: '番茄滑蛋套餐',
    description: '酸甜番茄裹着嫩滑鸡蛋，不辣下饭；配米饭和今日例汤。',
    priceCents: 2200,
    originalPriceCents: null,
    category: 'set',
    image: '/assets/dishes/tomato-egg.jpg',
    tags: ['不辣', '家常', '含米饭例汤'],
    isSignature: false,
    sortOrder: 2,
  },
  {
    name: '西兰花牛肉套餐',
    description: '大火快炒的嫩牛肉配爽脆西兰花，高蛋白更顶饱；配米饭和今日例汤。',
    priceCents: 2900,
    originalPriceCents: null,
    category: 'set',
    image: '/assets/dishes/beef-broccoli.jpg',
    tags: ['高蛋白', '不辣', '含米饭例汤'],
    isSignature: false,
    sortOrder: 3,
  },
  {
    name: '麻婆豆腐套餐',
    description: '豆腐嫩滑、肉末酥香，麻辣鲜香很下饭；配米饭和今日例汤。',
    priceCents: 2000,
    originalPriceCents: null,
    category: 'set',
    image: '/assets/dishes/mapo-tofu.jpg',
    tags: ['川味', '微辣', '含米饭例汤'],
    isSignature: false,
    sortOrder: 4,
  },
  {
    name: '糖醋里脊',
    description: '外酥里嫩的猪里脊，裹上酸甜开胃的糖醋汁。',
    priceCents: 1800,
    originalPriceCents: null,
    category: 'dish',
    image: '/assets/dishes/sweet-sour-pork.jpg',
    tags: ['酸甜', '下饭'],
    isSignature: false,
    sortOrder: 11,
  },
  {
    name: '干煸四季豆',
    description: '四季豆煸至干香起皱，肉末与干辣椒提味。',
    priceCents: 1200,
    originalPriceCents: null,
    category: 'dish',
    image: '/assets/dishes/green-beans.jpg',
    tags: ['干香', '微辣'],
    isSignature: false,
    sortOrder: 12,
  },
  {
    name: '清炒娃娃菜',
    description: '大火清炒，保留娃娃菜的清甜与脆嫩。',
    priceCents: 900,
    originalPriceCents: null,
    category: 'dish',
    image: '/assets/dishes/baby-cabbage.jpg',
    tags: ['清淡', '时蔬'],
    isSignature: false,
    sortOrder: 13,
  },
  {
    name: '鱼香茄子',
    description: '软糯茄子吸满鱼香汁，咸鲜微辣带一点回甜。',
    priceCents: 1400,
    originalPriceCents: null,
    category: 'dish',
    image: '/assets/dishes/eggplant.jpg',
    tags: ['下饭', '微辣'],
    isSignature: false,
    sortOrder: 14,
  },
  {
    name: '蛋炒饭',
    description: '米粒分明、蛋香十足，给忙碌的上午补足碳水。',
    priceCents: 300,
    originalPriceCents: null,
    category: 'staple',
    image: '/assets/dishes/fried-rice.jpg',
    tags: ['现炒'],
    isSignature: false,
    sortOrder: 21,
  },
  {
    name: '番茄蛋花汤',
    description: '酸甜清爽的家常汤，暖胃解腻。',
    priceCents: 300,
    originalPriceCents: null,
    category: 'staple',
    image: '/assets/dishes/tomato-egg-soup.jpg',
    tags: ['暖胃', '不辣'],
    isSignature: false,
    sortOrder: 22,
  },
  {
    name: '酸辣汤',
    description: '胡椒与香醋交织，酸辣开胃、微微发汗。',
    priceCents: 400,
    originalPriceCents: null,
    category: 'staple',
    image: '/assets/dishes/hot-sour-soup.jpg',
    tags: ['开胃', '微辣'],
    isSignature: false,
    sortOrder: 23,
  },
];

/** 演示取餐点。坐标是杭州滨江某产业园附近的演示值（GCJ-02），上线前请换成真实位置。 */
export const SEED_SPOTS = [
  { name: '1号装配车间 · 东门', address: '1号装配车间东侧员工通道旁', lat: 30.2103, lng: 120.2148, sortOrder: 1 },
  { name: '2号装配车间 · 西门', address: '2号装配车间西门门卫室旁', lat: 30.2068, lng: 120.2159, sortOrder: 2 },
  { name: '3号仓储中心 · 卸货区', address: '3号仓储中心北侧卸货区入口', lat: 30.2039, lng: 120.2087, sortOrder: 3 },
  { name: '研发楼 · 一层大厅', address: '研发楼一层大堂前台右侧', lat: 30.2122, lng: 120.2092, sortOrder: 4 },
  { name: '员工宿舍 · 3栋楼下', address: '3栋宿舍楼一层架空层', lat: 30.2052, lng: 120.2141, sortOrder: 5 },
];

/** 演示员工账号。role 决定可执行的操作：manager 店长、kitchen 后厨、courier 配送员。 */
export const SEED_EMPLOYEES = [
  { employeeNo: 'HJ1001', name: '王秀兰', role: 'manager', title: '店长', phone: '13800001001' },
  { employeeNo: 'HJ1002', name: '李建国', role: 'kitchen', title: '后厨主管', phone: '13800001002' },
  { employeeNo: 'HJ1003', name: '陈志强', role: 'courier', title: '配送员', phone: '13800001003' },
  { employeeNo: 'HJ1004', name: '刘敏', role: 'courier', title: '配送员', phone: '13800001004' },
];

/**
 * 仅在对应表为空时写入演示数据。
 * 这样服务重启不会重复插入，也不会动到已经产生的订单。
 *
 * @param {import('node:sqlite').DatabaseSync} db 数据库连接
 * @param {object} config 应用配置（提供初始密码和门店信息）
 */
export function seedDatabase(db, config) {
  const now = new Date();
  const nowIso = now.toISOString();

  // 员工：密码只保存 scrypt 摘要，初始密码来自配置。
  const employeeCount = db.prepare('SELECT COUNT(*) AS count FROM employees').get().count;
  if (employeeCount === 0) {
    const passwordHash = hashPassword(config.initialStaffPassword);
    const insert = db.prepare(
      `INSERT INTO employees
         (employee_no, name, role, title, phone, password_hash, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    );
    for (const employee of SEED_EMPLOYEES) {
      insert.run(
        employee.employeeNo,
        employee.name,
        employee.role,
        employee.title,
        employee.phone || '',
        passwordHash,
        nowIso,
        nowIso,
      );
    }
  }

  // 菜品
  const dishCount = db.prepare('SELECT COUNT(*) AS count FROM dishes').get().count;
  if (dishCount === 0) {
    const insert = db.prepare(
      `INSERT INTO dishes
         (name, description, price_cents, original_price_cents, category, image, tags,
          is_signature, is_sold_out, sort_order, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 1, ?, ?)`,
    );
    for (const dish of SEED_DISHES) {
      insert.run(
        dish.name,
        dish.description,
        dish.priceCents,
        dish.originalPriceCents,
        dish.category,
        dish.image,
        JSON.stringify(dish.tags),
        dish.isSignature ? 1 : 0,
        dish.sortOrder,
        nowIso,
        nowIso,
      );
    }
  }

  // 取餐点
  const spotCount = db.prepare('SELECT COUNT(*) AS count FROM delivery_spots').get().count;
  if (spotCount === 0) {
    const insert = db.prepare(
      `INSERT INTO delivery_spots (name, address, lat, lng, sort_order, active, created_at)
       VALUES (?, ?, ?, ?, ?, 1, ?)`,
    );
    for (const spot of SEED_SPOTS) {
      insert.run(spot.name, spot.address, spot.lat, spot.lng, spot.sortOrder, nowIso);
    }
  }

  // 公告：置顶一条 + 普通一条，内容可按实际运营情况修改。
  const announcementCount = db
    .prepare('SELECT COUNT(*) AS count FROM announcements')
    .get().count;
  if (announcementCount === 0) {
    const insert = db.prepare(
      `INSERT INTO announcements (title, content, is_pinned, active, created_at)
       VALUES (?, ?, ?, 1, ?)`,
    );
    insert.run(
      '冬季暖胃菜单已上线',
      '天气转凉，后厨即日起在套餐中搭配每日现熬例汤。本周招牌推荐「宫保鸡丁套餐」和「番茄滑蛋套餐」，售完即止，欢迎大家提前下单。',
      1,
      new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString(),
    );
    insert.run(
      '新增取餐点：研发楼一层大厅',
      '为方便研发楼同事取餐，即日起新增「研发楼 · 一层大厅」取餐点。下单时请选择离你最近的取餐点，餐品送达后小程序会第一时间通知你。',
      0,
      new Date(now.getTime() - 26 * 60 * 60 * 1000).toISOString(),
    );
  }

  // 给控制台一个轻量的初始化提示（测试里可通过 NODE_ENV=test 静默）。
  if (config.nodeEnv !== 'test' && employeeCount === 0) {
    console.log(
      `[初始化] 已写入演示数据：员工 ${SEED_EMPLOYEES.length} 人、菜品 ${SEED_DISHES.length} 道、取餐点 ${SEED_SPOTS.length} 个。`,
    );
  }
}

/** 导出给脚本使用：列出未来几天的营业日，便于生成“本周菜单”扩展。 */
export function upcomingBusinessDates(count = 7, start = new Date()) {
  const first = businessDate(start);
  return Array.from({ length: count }, (_, index) => addDays(first, index));
}
