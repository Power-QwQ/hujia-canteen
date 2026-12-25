/**
 * 小程序全局配置。
 *
 * 换电脑、换网络或上线时，通常只需要修改 API_BASE_URL：
 * - 本机联调：http://电脑无线局域网IP:3100（默认已指向当前这台电脑的 192.168.0.14）；
 * - 正式上线：必须换成已备案、已配置到小程序后台的 https 域名。
 *
 * 其他数值也集中放在这里，避免散落在各个页面里难以维护。
 */

module.exports = {
  /** 后端服务地址，结尾不要带斜杠。 */
  API_BASE_URL: 'http://192.168.0.14:3100',

  /** 网络请求超时时间（毫秒）。 */
  REQUEST_TIMEOUT: 12000,

  /** 品牌文案。 */
  BRAND: {
    name: '胡家食堂',
    english: 'HUJIA CANTEEN',
    slogan: '产业园里的热乎饭',
    intro: '胡家食堂专注为园区工厂食堂供餐：每日现炒、按需点餐、送到岗位附近。',
  },

  /** 单道菜一次最多可加的数量，与后端校验保持一致。 */
  CART_MAX_PER_DISH: 20,

  /** 本机存储键名。统一加 hujia_ 前缀，避免与其它数据冲突。 */
  STORAGE_KEYS: {
    SESSION: 'hujia_session_v1',
    DEVICE_ID: 'hujia_device_id_v1',
    CART: 'hujia_cart_v1',
    LAST_CONTACT: 'hujia_last_contact_v1',
    LAST_SPOT: 'hujia_last_spot_v1',
  },

  /** 轮询间隔（毫秒）：订单进度、消息、员工工作台会自动刷新。 */
  POLL_INTERVAL: 15000,

  /** 地图默认缩放级别（越大看得越近）。 */
  MAP_DEFAULT_SCALE: 14,
};
