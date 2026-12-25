/**
 * 胡家食堂小程序入口。
 *
 * 这里只做三件事：
 * 1. 记录状态栏与胶囊按钮的位置，供首页自定义导航使用；
 * 2. 静默准备“本机顾客账号”（首次打开时自动创建，老顾客回到原来的账号）；
 * 3. 预取门店公开配置，减少首页等待。
 *
 * 员工登录态与顾客登录态分开保存：同一部手机可以既点餐、又使用员工工作台，
 * 两套身份不会互相覆盖，也不会因为误点而把顾客操作送进员工接口。
 */

const config = require('./config/index');
const auth = require('./utils/auth');

App({
  /** 全局共享数据。页面通过 getApp() 读取，不需要重复计算。 */
  globalData: {
    brand: config.BRAND,
    statusBarHeight: 20,
    menuButtonTop: 24,
    menuButtonHeight: 32,
    navBarHeight: 44,
    config: null,
  },

  onLaunch() {
    this.measureNavigation();
    // 提前准备本机顾客账号。失败没有关系：具体页面会自行重试并展示引导。
    auth.ensureCustomerSession().catch((error) => {
      console.warn('[启动] 顾客账号尚未就绪：', error && error.message);
    });
    this.prefetchConfig();
  },

  /**
   * 计算自定义导航栏尺寸。
   * 首页把品牌头图铺满到状态栏，标题必须避开右上角的胶囊按钮，所以需要真实位置。
   */
  measureNavigation() {
    try {
      const windowInfo = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      const statusBarHeight = windowInfo.statusBarHeight || 20;
      let capsule = null;
      try {
        capsule = wx.getMenuButtonBoundingClientRect();
      } catch (error) {
        capsule = null;
      }
      if (capsule && capsule.height > 0 && capsule.top > 0) {
        this.globalData.statusBarHeight = statusBarHeight;
        this.globalData.menuButtonTop = capsule.top;
        this.globalData.menuButtonHeight = capsule.height;
        this.globalData.navBarHeight = (capsule.top - statusBarHeight) * 2 + capsule.height;
      } else {
        // 极少数环境拿不到胶囊位置，用常见的 44px 导航栏兜底。
        this.globalData.navBarHeight = 44;
      }
    } catch (error) {
      console.warn('[启动] 读取导航栏尺寸失败，使用默认值：', error && error.message);
    }
  },

  /** 预取公开配置，供后续页面优先使用。 */
  prefetchConfig() {
    // 延迟 require，避免启动阶段模块之间出现循环依赖。
    const api = require('./utils/api');
    api
      .getConfig()
      .then((data) => {
        this.globalData.config = data;
      })
      .catch(() => {
        // 预取失败时静默忽略，页面自己会再次请求并给出完整的错误提示。
      });
  },
});
