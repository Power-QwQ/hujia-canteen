/**
 * 首页 · 今日菜单
 *
 * 页面职责：
 * 1. 展示门店信息、今日主推与分类菜品；
 * 2. 管理本地“餐盘”（加菜、减菜），并实时算出台账；
 * 3. 点击“去结算”进入确认订单页。
 *
 * 说明：菜单与价格永远以后端返回为准；如果某道菜在顾客浏览期间售罄，
 * 回到本页时会自动刷新菜单，并把售罄菜品从餐盘结算范围中剔除。
 */

const app = getApp();
const api = require('../../utils/api');
const auth = require('../../utils/auth');
const cart = require('../../utils/cart');
const format = require('../../utils/format');
const ui = require('../../utils/ui');
const config = require('../../config/index');

/** 给一道菜补充界面需要的展示字段：价格文本、标签、当前餐盘数量。 */
function buildDishView(dish, cartMap) {
  return Object.assign({}, dish, {
    priceText: format.formatPrice(dish.priceCents),
    originalPriceText: dish.originalPriceCents ? format.formatPrice(dish.originalPriceCents) : '',
    firstTag: dish.tags && dish.tags.length ? dish.tags[0] : '',
    qty: cartMap[dish.id] || 0,
  });
}

Page({
  data: {
    // 自定义导航栏尺寸（来自 app.js 的真实测量结果）
    statusBarHeight: 20,
    navBarHeight: 44,
    brand: config.BRAND,
    greeting: '',
    dateLabel: '',

    // 门店公开信息
    campusName: '',
    serviceHours: '',
    spotCount: 0,

    // 页面状态
    loading: true,
    errorText: '',

    // 菜单数据（已整理成界面结构）
    categories: [],
    activeCategory: '',
    activeSubtitle: '',
    activeDishes: [],
    signatureDish: null,
    showHero: false,

    // 餐盘汇总
    cartCount: 0,
    cartTotalCents: 0,
    cartTotalText: '¥0',
  },

  onLoad() {
    const globalData = app.globalData;
    this.setData({
      statusBarHeight: globalData.statusBarHeight,
      navBarHeight: globalData.navBarHeight,
      greeting: format.greeting(),
      dateLabel: format.formatDateWithWeek() + ' · 今日供应',
    });
  },

  onShow() {
    // 每次回到首页都刷新问候语、菜单和餐盘：
    // 下单后从详情页返回、或菜品刚售罄时，看到的都是最新状态。
    this.setData({
      greeting: format.greeting(),
      dateLabel: format.formatDateWithWeek() + ' · 今日供应',
    });
    this.loadPage();
  },

  /** 下拉刷新：保留当前菜单，静默拉取最新数据。 */
  async onPullDownRefresh() {
    await this.loadPage({ silent: true });
    wx.stopPullDownRefresh();
  },

  /**
   * 加载菜单与门店配置。
   * @param {{silent?: boolean}} [options] silent=true 时不展示整页加载态
   */
  async loadPage(options) {
    const silent = Boolean(options && options.silent);
    if (!silent) this.setData({ loading: true, errorText: '' });

    try {
      // 顾客账号在后台静默准备；即使这一步失败，公开菜单也应当能先展示出来。
      await auth.ensureCustomerSession().catch((error) => {
        console.warn('[菜单] 顾客账号准备失败：', error && error.message);
      });
      const configPromise = app.globalData.config ? Promise.resolve(app.globalData.config) : api.getConfig();
      const results = await Promise.all([api.getMenu(), configPromise]);
      const menu = results[0];
      const publicConfig = results[1];
      app.globalData.config = publicConfig;
      this.menuData = menu;

      const categories = menu.categories.map((category) => ({
        key: category.key,
        label: category.label,
        subtitle: category.subtitle,
        count: category.dishes.length,
      }));
      // 尽量保留用户原来选中的分类；分类不存在时回到第一个分类。
      let activeCategory = this.data.activeCategory;
      if (!activeCategory || !categories.some((item) => item.key === activeCategory)) {
        activeCategory = categories.length ? categories[0].key : '';
      }

      this.setData({
        loading: false,
        errorText: '',
        categories,
        activeCategory,
        campusName: publicConfig.campusName,
        serviceHours: menu.serviceHours || publicConfig.serviceHours,
        spotCount: publicConfig.spots ? publicConfig.spots.length : 0,
      });
      this.renderMenu();
    } catch (error) {
      console.warn('[菜单] 加载失败：', error && error.message);
      if (silent && this.menuData) {
        // 已经有旧菜单可看时，下拉刷新失败不把页面清空，只轻声提醒。
        ui.toast((error && error.message) || '菜单刷新失败');
        return;
      }
      this.setData({
        loading: false,
        errorText: (error && error.message) || '菜单加载失败，请稍后重试',
        categories: [],
        activeDishes: [],
        signatureDish: null,
        showHero: false,
      });
    }
  },

  /** 根据内存里的菜单与本地餐盘，重新计算当前分类要展示的菜品和餐盘合计。 */
  renderMenu() {
    const menu = this.menuData;
    if (!menu) return;

    const cartMap = cart.read();
    const dishViews = menu.dishes.map((dish) => buildDishView(dish, cartMap));
    const activeCategory = this.data.activeCategory;
    const currentCategory = menu.categories.find((category) => category.key === activeCategory);
    const signatureDish = dishViews.find((dish) => dish.isSignature) || null;

    // 招牌菜在顶部大图卡片里展示；切到套餐分类时，网格里不再重复出现它。
    const activeDishes = dishViews.filter((dish) => {
      if (dish.category !== activeCategory) return false;
      if (activeCategory === 'set' && dish.isSignature) return false;
      return true;
    });

    const view = cart.buildView(cartMap, menu.dishes);
    this.setData({
      signatureDish,
      showHero: activeCategory === 'set' && Boolean(signatureDish),
      activeDishes,
      activeSubtitle: currentCategory ? currentCategory.subtitle : '',
      cartCount: view.count,
      cartTotalCents: view.totalCents,
      cartTotalText: format.formatPrice(view.totalCents),
    });
  },

  /** 切换菜品分类。 */
  onCategoryTap(event) {
    const key = event.currentTarget.dataset.key;
    if (!key || key === this.data.activeCategory) return;
    // 先更新选中的分类，再按新分类重新筛选菜品。
    this.setData({ activeCategory: key }, () => this.renderMenu());
  },

  /**
   * 加菜或减菜。按钮通过 data-id / data-delta 传入菜品编号和增减量。
   * 所有数量上限、售罄检查都在这里统一处理，模板里不用写判断逻辑。
   */
  adjustDish(event) {
    const dishId = Number(event.currentTarget.dataset.id);
    const delta = Number(event.currentTarget.dataset.delta);
    if (!dishId || !delta || !this.menuData) return;

    const dish = this.menuData.dishes.find((item) => item.id === dishId);
    if (!dish) return;
    if (dish.isSoldOut) {
      ui.toast('这道菜今天已经售罄啦，看看别的吧');
      return;
    }

    const result = cart.adjust(dishId, delta);
    if (result.limited) {
      ui.toast('单道菜最多加 ' + config.CART_MAX_PER_DISH + ' 份，不够可以分两单');
    }
    this.renderMenu();

    // 加菜时给一点轻微的触感反馈；不支持振动的设备会静默失败，不影响功能。
    if (delta > 0 && !result.limited) {
      wx.vibrateShort({ type: 'light', fail() {} });
    }
  },

  /** 进入确认订单页。 */
  goCheckout() {
    if (this.data.cartCount <= 0) return;
    wx.navigateTo({ url: '/pages/order-confirm/order-confirm' });
  },

  /** 加载失败后的重试。 */
  retry() {
    this.loadPage();
  },
});
