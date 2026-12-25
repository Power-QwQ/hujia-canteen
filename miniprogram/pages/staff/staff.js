/**
 * 员工专用页：一个页面同时承担“员工登录”和“员工工作台”两种形态。
 *
 * 为什么把登录与工作台放在同一个页面？
 * 因为“员工专用”是底部导航直接进入的页面，顾客误点时应该先看到清晰的提醒和
 * 登录表单，而不是直接看到工作数据；员工登录成功后则原地切换为工作台，
 * 不需要额外的页面跳转，返回时也不会出现“登录页”这种中间页。
 *
 * 身份隔离约定：
 * - 员工令牌保存在独立的本地会话里，顾客点餐的令牌完全不受影响；
 * - 退出员工账号只清除员工会话，顾客仍然可以继续点餐；
 * - 所有员工接口都带 auth: 'staff'，后端会再次校验角色与权限。
 */

const config = require('../../config/index');
const api = require('../../utils/api');
const auth = require('../../utils/auth');
const format = require('../../utils/format');
const ui = require('../../utils/ui');
const poller = require('../../utils/poller');

/** 用印章风格的单字代表员工头像，避免引入真实照片。 */
function staffSeal(user) {
  const role = user && user.role;
  if (role === 'manager') return '店';
  if (role === 'kitchen') return '厨';
  if (role === 'courier') return '骑';
  return '员';
}

/**
 * 把后端返回的考勤记录整理成界面直接可用的字段。
 * 三种状态：none（今天还没打卡）、working（工作中）、done（今天已下班）。
 */
function decorateAttendance(record) {
  if (!record || !record.clockInAt) {
    return { state: 'none', record: null, dateLabel: '' };
  }
  const working = Boolean(record.isWorking);
  return {
    state: working ? 'working' : 'done',
    dateLabel: format.formatWorkDate(record.workDate),
    record: {
      clockInText: format.formatTime(record.clockInAt),
      clockOutText: record.clockOutAt ? format.formatTime(record.clockOutAt) : '进行中',
      durationText: working
        ? format.formatDuration(record.elapsedMinutes)
        : format.formatDuration(record.workMinutes),
    },
  };
}

/** 工作台四个待办状态，配色与订单列表的标签颜色保持同一套语义。 */
function buildTiles(counts) {
  const source = counts || {};
  return [
    { key: 'pending', label: '待接单', hint: '等待后厨接单', count: Number(source.pending) || 0, tone: 'amber' },
    { key: 'preparing', label: '备餐中', hint: '后厨正在备餐', count: Number(source.preparing) || 0, tone: 'orange' },
    { key: 'delivering', label: '配送中', hint: '骑手正在路上', count: Number(source.delivering) || 0, tone: 'blue' },
    { key: 'delivered', label: '待确认', hint: '已送达待确认', count: Number(source.delivered) || 0, tone: 'green' },
  ];
}

Page({
  data: {
    // 布局与问候语
    statusBarHeight: 20,
    navBarHeight: 44,
    greeting: '',
    todayLabel: '',

    // 登录形态
    loggedIn: false,
    staff: null,
    staffInitial: '员',
    roleLabel: '',
    staffNoLabel: '',
    employeeNo: '',
    password: '',
    showPassword: false,
    focusField: '',
    submitting: false,
    loginError: '',
    expiredNotice: '',
    loggingOut: false,
    demoStaff: [],

    // 工作台形态
    pageLoading: false,
    dataError: '',
    attendanceState: 'none',
    attendance: null,
    attendanceDateLabel: '',
    clockBusy: false,
    tiles: [],
    totalOrders: 0,
    revenueText: '¥0',
    completedCount: 0,
    cancelledCount: 0,
  },

  onLoad() {
    const appInfo = getApp().globalData || {};
    this.setData({
      statusBarHeight: appInfo.statusBarHeight || 20,
      navBarHeight: appInfo.navBarHeight || 44,
      greeting: format.greeting(),
      todayLabel: format.formatDateWithWeek(),
    });
  },

  onShow() {
    // 每次回到本页都刷新问候语与公开配置；公开配置失败不阻塞登录。
    this.setData({ greeting: format.greeting(), todayLabel: format.formatDateWithWeek() });
    this.loadDemoAccounts();
    this.enterFromSession();
    // 工作台每 15 秒自动刷新一次；页面隐藏或卸载时停止，避免后台无谓请求。
    poller.startAutoRefresh(this, () => this.backgroundRefresh(), config.POLL_INTERVAL);
  },

  onHide() {
    poller.stopAutoRefresh(this);
  },

  onUnload() {
    poller.stopAutoRefresh(this);
  },

  async onPullDownRefresh() {
    if (this.data.loggedIn) {
      await this.loadWorkbench(true);
    } else {
      await this.loadDemoAccounts();
    }
    wx.stopPullDownRefresh();
  },

  /**
   * 读取公开配置里的“演示账号”。生产环境关闭 DEMO_HINTS 后后端不会下发，
   * 页面也就不会展示这块卡片，不需要改前端代码。
   */
  async loadDemoAccounts() {
    try {
      let publicConfig = getApp().globalData.config;
      if (!publicConfig) {
        publicConfig = await api.getConfig();
        getApp().globalData.config = publicConfig;
      }
      const demoList =
        publicConfig && publicConfig.demo && Array.isArray(publicConfig.demo.staff)
          ? publicConfig.demo.staff
          : [];
      this.setData({ demoStaff: demoList });
    } catch (error) {
      // 登录前拿不到配置没关系，用户提交登录时仍会得到准确提示。
      console.warn('[staff] 读取公开配置失败：', error && error.message);
    }
  },

  /** 根据本地员工会话决定展示登录页还是工作台。 */
  enterFromSession() {
    const staff = auth.getStaffUser();
    if (!staff) {
      this.resetToGuest();
      return;
    }
    // 从订单页返回时保留上次数据，静默刷新即可，避免工作台整块闪一下。
    const sameStaff = Boolean(this.data.loggedIn && this.data.staff && this.data.staff.id === staff.id);
    this.applyStaff(staff);
    this.loadWorkbench(sameStaff);
  },

  /** 把员工信息写入界面。 */
  applyStaff(user) {
    this.setData({
      loggedIn: true,
      staff: user,
      staffInitial: staffSeal(user),
      roleLabel: user.roleLabel || '员工',
      staffNoLabel: '工号 ' + (user.employeeNo || '—'),
    });
  },

  /** 回到未登录形态，并清空工作台里可能残留的旧数据。 */
  resetToGuest() {
    this.setData({
      loggedIn: false,
      staff: null,
      staffInitial: '员',
      roleLabel: '',
      staffNoLabel: '',
      pageLoading: false,
      dataError: '',
      attendanceState: 'none',
      attendance: null,
      attendanceDateLabel: '',
      clockBusy: false,
      tiles: [],
      totalOrders: 0,
      revenueText: '¥0',
      completedCount: 0,
      cancelledCount: 0,
    });
  },

  /** 输入框更新：工号和密码共用同一个处理函数，靠 data-field 区分。 */
  onLoginInput(event) {
    const field = event.currentTarget.dataset.field;
    if (field !== 'employeeNo' && field !== 'password') return;
    this.setData({ [field]: event.detail.value, loginError: '', expiredNotice: '' });
  },

  onFieldFocus(event) {
    this.setData({ focusField: event.currentTarget.dataset.field || '' });
  },

  onFieldBlur() {
    this.setData({ focusField: '' });
  },

  toggleShowPassword() {
    this.setData({ showPassword: !this.data.showPassword });
  },

  /** 点击演示账号：把工号和密码填入表单，方便验收时快速切换不同角色。 */
  fillDemo(event) {
    const index = Number(event.currentTarget.dataset.index);
    const demo = this.data.demoStaff[index];
    if (!demo) return;
    this.setData({
      employeeNo: demo.employeeNo || '',
      password: demo.password || '',
      loginError: '',
      expiredNotice: '',
    });
  },

  /** 提交工号登录。成功后原地切换到工作台。 */
  async submitLogin() {
    if (this.data.submitting) return;
    const employeeNo = String(this.data.employeeNo || '').trim();
    const password = String(this.data.password || '');
    if (!employeeNo) {
      this.setData({ loginError: '请先输入员工工号' });
      return;
    }
    if (!password) {
      this.setData({ loginError: '请输入登录密码' });
      return;
    }

    this.setData({ submitting: true, loginError: '', expiredNotice: '' });
    try {
      const result = await auth.loginStaff(employeeNo, password);
      // 共用设备上不保留密码；工号也一并清空，避免下一位员工误用上一位的账号。
      this.setData({ submitting: false, employeeNo: '', password: '', showPassword: false });
      this.applyStaff(result.user);
      await this.loadWorkbench(false);
    } catch (error) {
      this.setData({ submitting: false, loginError: (error && error.message) || '登录失败，请稍后重试' });
    }
  },

  /** 判断错误是否意味着员工登录已失效，需要重新登录。 */
  isAuthError(error) {
    if (!error) return false;
    return error.status === 401 || error.code === 'UNAUTHORIZED' || error.code === 'TOKEN_EXPIRED';
  },

  /** 员工会话过期或被注销：回到登录形态并说明原因。 */
  handleExpired() {
    this.resetToGuest();
    this.setData({
      expiredNotice: '登录已过期，请重新输入工号和密码登录。',
      password: '',
    });
  },

  /**
   * 加载工作台概况。
   * @param {boolean} silent 为 true 时表示定时/返回刷新：失败只轻提示，不把已有内容换成错误页
   */
  async loadWorkbench(silent) {
    if (!this.data.loggedIn) return;
    if (!silent) this.setData({ pageLoading: true, dataError: '' });
    try {
      const overview = await api.getStaffOverview();
      this.applyOverview(overview);
    } catch (error) {
      if (this.isAuthError(error)) {
        this.handleExpired();
        return;
      }
      if (silent) {
        ui.toastError(error);
        return;
      }
      this.setData({ dataError: (error && error.message) || '工作台加载失败，请稍后重试' });
    } finally {
      if (!silent) this.setData({ pageLoading: false });
    }
  },

  /** 定时刷新任务：只在已登录时请求后端，未登录时什么都不做。 */
  async backgroundRefresh() {
    if (!this.data.loggedIn) return;
    if (!auth.getStaffUser()) {
      this.handleExpired();
      return;
    }
    await this.loadWorkbench(true);
  },

  /** 把工作台概况写入界面。 */
  applyOverview(overview) {
    if (!overview) return;
    const counts = overview.counts || {};
    const attendanceView = decorateAttendance(overview.todayAttendance);
    this.setData({
      tiles: buildTiles(counts),
      totalOrders: Number(overview.total) || 0,
      revenueText: format.formatPrice(overview.revenueCents || 0),
      completedCount: Number(counts.completed) || 0,
      cancelledCount: Number(counts.cancelled) || 0,
      attendanceState: attendanceView.state,
      attendance: attendanceView.record,
      attendanceDateLabel: attendanceView.dateLabel || '',
    });
  },

  /** 把单次打卡接口返回的考勤记录立即反映到界面，不必等概况刷新。 */
  applyAttendanceRecord(record) {
    const view = decorateAttendance(record);
    this.setData({
      attendanceState: view.state,
      attendance: view.record,
      attendanceDateLabel: view.dateLabel || '',
    });
  },

  /**
   * 上下班打卡共用入口。
   * 能否打卡以服务端状态为准：本地状态只决定按钮文案，真正的重复/顺序校验由后端完成。
   */
  async onClockTap() {
    if (this.data.clockBusy) return;
    if (this.data.attendanceState === 'done') {
      ui.toast('今天已经打过下班卡了');
      return;
    }
    const isClockIn = this.data.attendanceState === 'none';
    const confirmed = await ui.confirmModal({
      title: isClockIn ? '开始上班打卡？' : '确认下班打卡？',
      content: isClockIn
        ? '系统会记录当前时间作为今天的上班时间，之后可以正常接单与配送。'
        : '系统会记录当前时间作为下班时间，并结算今天的工作时长。',
      confirmText: isClockIn ? '确认上班' : '确认下班',
      cancelText: '再想想',
    });
    if (!confirmed) return;

    this.setData({ clockBusy: true });
    try {
      const record = isClockIn ? await api.clockIn() : await api.clockOut();
      this.applyAttendanceRecord(record);
      ui.toastSuccess(isClockIn ? '上班打卡成功' : '下班打卡成功');
      // 工作台里的“今日订单”不因打卡而改变，但静默同步一次可确保日期与统计一致。
      await this.loadWorkbench(true);
    } catch (error) {
      if (this.isAuthError(error)) {
        this.handleExpired();
        return;
      }
      ui.toastError(error);
      // 409 往往表示账号在另一台设备上已打卡，重新拉取一次让界面与服务器保持一致。
      if (error && error.status === 409) await this.loadWorkbench(true);
    } finally {
      this.setData({ clockBusy: false });
    }
  },

  /** 退出员工账号：先确认，再通知后端注销令牌；顾客会话不会被清除。 */
  async onLogout() {
    if (this.data.loggingOut) return;
    const confirmed = await ui.confirmModal({
      title: '退出员工账号？',
      content: '退出后需要重新输入工号和密码才能进入工作台。顾客点餐和购物车不受影响。',
      confirmText: '退出登录',
      cancelText: '继续工作',
    });
    if (!confirmed) return;
    this.setData({ loggingOut: true });
    await auth.logoutStaff();
    this.resetToGuest();
    this.setData({ loggingOut: false, password: '', expiredNotice: '' });
    ui.toast('已退出员工账号');
  },

  /** 返回顾客点餐页。 */
  goMenu() {
    wx.switchTab({ url: '/pages/menu/menu' });
  },

  /** 点击概览卡片或“订单管理”，带着筛选条件进入员工订单页。 */
  goStaffOrders(event) {
    const filter = (event.currentTarget.dataset.filter || 'all').trim();
    wx.navigateTo({ url: '/pages/staff-orders/staff-orders?filter=' + encodeURIComponent(filter) });
  },

  goAttendance() {
    wx.navigateTo({ url: '/pages/staff-attendance/staff-attendance' });
  },

  goPassword() {
    wx.navigateTo({ url: '/pages/staff-password/staff-password' });
  },

  retryWorkbench() {
    this.loadWorkbench(false);
  },
});
