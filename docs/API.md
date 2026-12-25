# 胡家食堂后端接口说明

后端是一个零第三方依赖的 Node.js HTTP 服务，默认监听 `0.0.0.0:3100`，数据存储使用 Node 内置的 SQLite。本文档描述当前版本的对外接口，代码实现见 `server/src/app.js` 与 `server/src/services/`。

## 通用约定

- **Base URL**：本机为 `http://127.0.0.1:3100`，当前电脑的无线局域网地址为 `http://192.168.0.14:3100`。
- **数据格式**：请求与响应均为 JSON，请求需带 `Content-Type: application/json`（GET 除外）。
- **成功响应**：HTTP `200`（创建订单/资源为 `201`），结构为 `{ "ok": true, "data": ... }`。
- **失败响应**：`{ "ok": false, "error": { "code": "错误码", "message": "可直接展示给用户的中文说明", "details": ... } }`。常见 HTTP 状态：`400` 参数错误、`401` 未登录或登录过期、`403` 无权限、`404` 不存在、`409` 状态冲突、`422` 校验失败、`429` 请求过于频繁。
- **鉴权方式**：在请求头携带 `Authorization: Bearer <token>`。令牌分“顾客令牌”和“员工令牌”，由对应登录接口签发，接口会校验令牌类型和角色；顾客令牌不能调用员工接口，反之亦然。
- **金额单位**：所有金额字段以“分”为单位的整数表示（例如 `2600` 表示 26 元），前端只负责显示格式化。
- **时间格式**：ISO 8601 字符串，例如 `2026-12-25T04:30:00.000Z`。

## 公开接口（无需登录）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查，返回 `status`、`time`、`version`、`database` |
| GET | `/api/config` | 公开门店配置：门店名、取餐点列表、支付说明、营业/预计时间、演示提示等 |
| GET | `/api/menu` | 今日菜单：分类 `categories`、菜品 `dishes`（含价格、图片、标签、是否招牌、是否售罄）及营业信息 |

## 登录与会话

| 方法 | 路径 | 鉴权 | 请求体 | 说明 |
| --- | --- | --- | --- | --- |
| POST | `/api/auth/customer/login` | 无 | `{ "deviceId": "8~80位字母数字下划线连字符" }` | 体验登录：同一设备号对应同一顾客，首次自动创建账号；返回 `token`、`expiresAt`、`user` |
| POST | `/api/auth/customer/wechat` | 无 | `{ "code": "wx.login 返回的 code", "deviceId": "可选" }` | 预留的微信一键登录；仅在后端配置了 `WECHAT_APP_ID/SECRET` 后可用 |
| POST | `/api/auth/staff/login` | 无 | `{ "employeeNo": "HJ1001", "password": "..." }` | 员工工号登录；返回 `token`、`expiresAt`、`user`（含角色、姓名、工号）；连续失败会触发限流 |
| POST | `/api/auth/logout` | 任意令牌 | `{}` | 注销当前令牌（使其立即失效） |
| GET | `/api/auth/session` | 任意令牌 | — | 返回当前令牌对应的 `role`（`customer` / `employee`）与 `user` |

**员工角色**：`manager` 店长、`kitchen` 后厨、`courier` 配送员。

## 顾客接口

以下接口均需要**顾客令牌**。

### 个人资料与首页概况

| 方法 | 路径 | 请求体 / 参数 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/customer/me` | — | 当前顾客资料（姓名、手机号、部门、昵称等） |
| PUT | `/api/customer/me` | `{ "name"?, "phone"?, "department"? }` | 修改资料；字段按后端规则校验（如手机号格式） |
| GET | `/api/customer/overview` | — | `unreadCount` 未读消息数、`activeOrders` 进行中订单列表、`activeTotal` 数量 |

### 订单

| 方法 | 路径 | 请求体 / 参数 | 说明 |
| --- | --- | --- | --- |
| POST | `/api/orders` | 见下方 | 创建订单。成功返回 `{ "order": {...}, "idempotent": false }`；重复提交相同 `requestId` 返回已有订单并置 `idempotent: true` |
| GET | `/api/orders` | `status=all/active/completed/cancelled`，`limit=1~50`，`offset>=0` | 当前顾客的订单列表，返回 `{ items, total, limit, offset }` |
| GET | `/api/orders/:id` | — | 订单详情（仅本人订单）；含明细、进度事件、取餐点、骑手位置/预计时间等展示字段 |
| POST | `/api/orders/:id/complete` | `{}` | 顾客确认用餐完成：仅“已送达”状态可调用，变为“已完成” |
| POST | `/api/orders/:id/cancel` | `{}` | 顾客取消订单：仅“待接单”状态可自助取消 |

`POST /api/orders` 请求体示例：

```json
{
  "requestId": "req-20261225-abcd1234",
  "spotId": 1,
  "items": [
    { "dishId": 1, "quantity": 1 },
    { "dishId": 5, "quantity": 2 }
  ],
  "contactName": "张师傅",
  "contactPhone": "13800001234",
  "remark": "少辣，不要香菜"
}
```

- `requestId`：8~64 位字母/数字/下划线/连字符（可选但强烈建议传入；客户端每次提交流程生成一个，重试沿用同一个即可防重）。
- `spotId`：有效的取餐点 id，来自 `/api/config` 的 `spots`。
- `items`：`dishId` 为菜品 id，`quantity` 为正整数；数量、菜品存在性、是否售罄由服务端校验；价格以服务端菜单为准重新计算。
- `contactName`（1~20 字）、`contactPhone`（11 位手机号）必填；`remark` 可为空且长度受限。

### 消息

| 方法 | 路径 | 请求体 / 参数 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/messages` | `limit=1~100`（默认 60） | 返回通知列表 `notifications`、公告 `announcements`、未读数 `unreadCount` |
| POST | `/api/messages/read` | `{ "ids"?: [1,2,3] }` | 将指定通知标为已读；不传 `ids` 表示全部已读 |

## 员工接口

以下接口均需要**员工令牌**；具体的角色/归属校验见“订单状态与权限”。

### 工作台与订单

| 方法 | 路径 | 请求体 / 参数 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/staff/me` | — | 当前员工资料 + `todayAttendance` 今日考勤状态 |
| GET | `/api/staff/overview` | — | 工作台统计（今日订单数、各状态数量、待处理数量等）+ 今日考勤 + `etaRules` + 服务器当前时间 `now` |
| GET | `/api/staff/orders` | `scope=today/active/history`，`status=pending,preparing`（可选），`limit=1~100` | 员工可见的订单列表，返回 `{ scope, orders }` |
| GET | `/api/staff/orders/:id` | — | 单个订单详情（员工视角，含可执行操作提示） |
| POST | `/api/staff/orders/:id/accept` | `{}` | 接单：`pending → preparing` |
| POST | `/api/staff/orders/:id/dispatch` | `{}` | 开始配送：`preparing → delivering`，记录配送骑手 |
| POST | `/api/staff/orders/:id/arrive` | `{}` | 确认送达：`delivering → delivered`（骑手本人或店长） |
| POST | `/api/staff/orders/:id/cancel` | `{ "reason": "..." }` | 店长取消订单：仅 `pending` 或 `preparing`，必须填写原因 |

### 考勤

| 方法 | 路径 | 请求体 / 参数 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/staff/attendance` | `limit=1~90`（默认 30） | 返回今日出勤状态、考勤记录、本周/本月工时汇总 |
| POST | `/api/staff/attendance/clock-in` | `{}` | 上班打卡；当天已打上班卡或已打下班卡时返回冲突提示 |
| POST | `/api/staff/attendance/clock-out` | `{}` | 下班打卡；需先打上班卡且尚未打下班卡 |

### 账号

| 方法 | 路径 | 请求体 | 说明 |
| --- | --- | --- | --- |
| PUT | `/api/staff/password` | `{ "oldPassword": "...", "newPassword": "..." }` | 修改密码；校验旧密码与强度；成功后该员工此前的令牌全部失效 |

## 订单状态与权限

```text
pending ──accept──▶ preparing ──dispatch──▶ delivering ──arrive──▶ delivered ──complete(顾客)──▶ completed
   │                    │
   └── cancel ──────────┴──▶ cancelled
```

| 操作 | 允许的角色 | 前置状态 | 额外约束 |
| --- | --- | --- | --- |
| 接单 `accept` | 店长、后厨 | `pending` | — |
| 开始配送 `dispatch` | 店长、配送员 | `preparing` | 记录执行配送的骑手 |
| 我已到达 / 确认送达 `arrive` | 配送员、店长 | `delivering` | 若订单已有骑手，则只能由该骑手本人或店长执行 |
| 店长取消 `cancel` | 店长 | `pending` / `preparing` | 必须提交非空取消原因；会生成顾客通知 |
| 顾客取消 `/api/orders/:id/cancel` | 下单顾客本人 | `pending` | 配送开始后不可自助取消 |
| 顾客完成 `/api/orders/:id/complete` | 下单顾客本人 | `delivered` | 员工端没有“替顾客完成”的接口 |

每次状态变更都会写入订单事件时间线并生成对应通知，也会计入员工端的统计。

## 其它约定

- 服务端返回的“预计送达时间/已过分钟数”等展示值随每次查询重新计算，前端可直接展示。
- 身份令牌默认有时效（见登录响应的 `expiresAt`）；过期后接口返回 `401`，顾客端会自动重新体验登录并重试一次，员工端则需要重新登录。
- 接口只使用标准 `Authorization` 头，不使用 Cookie，方便未来接入 H5 管理后台或其它客户端。
- 需要调整路由时，请同步更新 `miniprogram/utils/api.js`（前端唯一接口清单）与本文件。
