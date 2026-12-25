/**
 * 员工考勤打卡页
 *
 * 功能：
 * - 顶部实时时钟，显示当前日期与问候语；
 * - 今日考勤卡：根据“还没打卡 / 工作中 / 已下班”三种状态，
 *   分别提供“上班打卡”“下班打卡”或“今日已完成”的提示；
 * - 考勤汇总：本月出勤天数、本月工时、累计出勤天数；
 * - 最近 30 天的打卡记录。
 *
 * 打卡规则由后端保证：同一天只能打一次上班卡，先上班后下班；
 * 页面每次打卡前后都会重新拉取考勤，避免其他设备已打卡造成界面状态过期。
 */

const config = require('../../config/index');
const api = require('../../utils/api');
const auth = require('../../utils/auth');
const format = require('../../utils/format');
const ui = require('../../utils/ui');
const poller = require('../../utils/poller');

/** 把分钟数换算成保留一位小数的“小时”展示文本，例如 510 → 8.5，480 → 8。 */
function minutesToHoursText(minutes) {
  const value = Math.max(0, Number(minutes) || 0);
  if (value === 0) return '0';
  const rounded = Math.round((value / 60) * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/** 取设备本地日期，格式 YYYY-MM-DD，用来判断哪条记录是“今天”。 */
function localDateKey() {
  const now = new Date();
  return now.getFullYear() + '-' + twoDigits(now.getMonth() + 1) + '-' + twoDigits(now.getDate());
}

/** 给分补零的本地小工具，避免页面里重复写。 */
function twoDigits(value) {
  return value < 10 ? '0' + value : String(value);
}

/**
 * 把一条后端考勤记录加工成页面直接可用的展示数据。
 * 后端字段：workDate / clockInAt / clockOutAt / workMinutes / elapsedMinutes / isWorking / statusLabel
 */
function decorateRecord(record) {
  const isToday = record.workDate === localDateKey();
  return {
    id: record.id,
    workDate: record.workDate,
    clockInAt: record.clockInAt,
    clockOutAt: record.clockOutAt || '',
    isWorking: Boolean(record.isWorking),
    dateLabel: isToday ? '今天' : format.formatWorkDate(record.workDate),
    subDateLabel: isToday ? format.formatWorkDate(record.workDate) : '',
    clockInText: format.formatTime(record.clockInAt),
    clockOutText: record.clockOutAt ? format.formatTime(record.clockOutAt) : '',
    workMinutesText: format.formatDuration(record.workMinutes),
    elapsedText: format.formatDuration(record.elapsedMinutes),
    statusLabel: record.statusLabel || (record.isWorking ? '工作中' : '已下班'),
  };
}

Page({
  data: {
    // 当前员工与实时时钟
    staffName: '',
    staffRoleLabel: '',
    employeeNo: '',
    greetingText: '',
    nowTime: '--:--',
    nowSeconds: '00',
    nowDateText: '',

    // 加载状态
    loading: true,
    loadError: '',
    hasLoaded: false,
    updatedText: '',

    // 今日考勤（没有记录时为 null）与界面状态：in 待上班 / out 工作中 / done 已完成
    today: null,
    todayState: 'in',
    todayStateTitle: '',
    todayStateBadge: '',
    todayStateDesc: '',
    punchKicker: 'CLOCK IN',
    punchText: '上班打卡',
    punchHint: '',

    // 汇总与历史记录
    monthLabel: '',
    summary: {
      monthDays: 0,
      monthHoursText: '0',
      totalDays: 0,
      totalMinutesText: '0分钟',
    },
    records: [],

    // 正在提交打卡，防止重复点击
    clocking: false,
  },

  onLoad() {
    this.tickClock();
  },

  onShow() {
    if (!this.ensureStaff()) return;
    this.tickClock();
    // 时钟每秒更新一次，让页面上的时间保持准确。
    this.startClockTimer();
    // 每 15 秒同步一次考勤状态；例如员工在另一台设备打了卡，这里会自动更新。
    poller.startAutoRefresh(this, () => this.backgroundRefresh(), config.POLL_INTERVAL);
    this.loadAttendance(this.data.hasLoaded);
  },

  onHide() {
    this.stopTimers();
  },

  onUnload() {
    this.stopTimers();
    this._loadSeq = (this._loadSeq || 0) + 1;
  },

  async onPullDownRefresh() {
    if (auth.getStaffUser()) {
      await this.loadAttendance(this.data.hasLoaded);
    }
    wx.stopPullDownRefresh();
  },

  /** 校验员工登录态。没有登录或切换了顾客身份时，回到员工专用页登录。 */
  ensureStaff() {
    const staff = auth.getStaffUser();
    if (!staff) {
      this.redirectToStaffLogin();
      return null;
    }
    this.staff = staff;
    this.setData({
      staffName: staff.name || '员工',
      staffRoleLabel: staff.roleLabel || '员工',
      employeeNo: staff.employeeNo || '',
    });
    return staff;
  },

  startClockTimer() {
    clearInterval(this._clockTimer);
    this._clockTimer = setInterval(() => this.tickClock(), 1000);
  },

  stopTimers() {
    clearInterval(this._clockTimer);
    this._clockTimer = null;
    poller.stopAutoRefresh(this);
  },

  /**
   * 每秒刷新顶部时钟。如果今天正在上班，同时本地重算“已工作多久”，
   * 这样不用等 15 秒轮询，工时也会一分钟一分钟地往上走。
   */
  tickClock() {
    const now = new Date();
    const patch = {
      nowTime: twoDigits(now.getHours()) + ':' + twoDigits(now.getMinutes()),
      nowSeconds: twoDigits(now.getSeconds()),
      nowDateText: format.formatDateWithWeek(now),
      greetingText: format.greeting(now),
    };
    // 只有正在上班时才需要实时更新已工作时长。
    const today = this.data.today;
    if (today && today.isWorking && today.clockInAt) {
      const start = new Date(today.clockInAt).getTime();
      if (Number.isFinite(start)) {
        const elapsedMinutes = Math.max(0, Math.floor((now.getTime() - start) / 60000));
        const elapsedText = format.formatDuration(elapsedMinutes);
        if (elapsedText !== today.elapsedText) {
          patch['today.elapsedText'] = elapsedText;
          patch.punchHint = '当前已工作 ' + elapsedText + '，下班时记得打卡';
        }
      }
    }
    this.setData(patch);
  },

  redirectToStaffLogin() {
    if (this._redirecting) return;
    this._redirecting = true;
    this.stopTimers();
    ui.toast('请先登录员工账号');
    setTimeout(() => {
      wx.switchTab({
        url: '/pages/staff/staff',
        complete: () => {
          this._redirecting = false;
        },
      });
    }, 350);
  },

  handleExpired() {
    if (this._expiredShown) return;
    this._expiredShown = true;
    this.stopTimers();
    wx.showModal({
      title: '登录已过期',
      content: '请重新登录员工账号后继续查看考勤。顾客点餐不受影响。',
      showCancel: false,
      confirmText: '去登录',
      confirmColor: '#C44820',
      complete: () => {
        wx.switchTab({
          url: '/pages/staff/staff',
          complete: () => {
            this._expiredShown = false;
          },
        });
      },
    });
  },

  isAuthError(error) {
    if (!error) return false;
    return error.status === 401 || error.code === 'UNAUTHORIZED' || error.code === 'TOKEN_EXPIRED';
  },

  /**
   * 根据今日考勤记录，推导出界面上的状态文案与按钮样式。
   * @param {object|null} today 已经过 decorateRecord 处理的今日记录
   */
  applyTodayState(today) {
    if (!today) {
      this.setData({
        today: null,
        todayState: 'in',
        todayStateTitle: '开始今天的班次',
        todayStateBadge: '待打卡',
        todayStateDesc: '先打上班卡，再开始一天的忙碌。考勤与接单相互独立，忘了打卡也不会影响处理订单。',
        punchKicker: 'CLOCK IN',
        punchText: '上班打卡',
        punchHint: '点击记录今天的上班时间',
      });
      return;
    }
    if (today.isWorking) {
      this.setData({
        today,
        todayState: 'out',
        todayStateTitle: '今天正在工作中',
        todayStateBadge: '工作中',
        todayStateDesc: '上班卡已记录。下班时记得回来打下班卡，系统会自动结算你今天的工时。',
        punchKicker: 'CLOCK OUT',
        punchText: '下班打卡',
        punchHint: '当前已工作 ' + today.elapsedText + '，下班时记得打卡',
      });
      return;
    }
    this.setData({
      today,
      todayState: 'done',
      todayStateTitle: '今天的班次已结束',
      todayStateBadge: '已完成',
      todayStateDesc: '上下班打卡都已完成，辛苦啦。好好休息，明天继续。',
      punchKicker: 'ALL DONE',
      punchText: '今日已完成',
      punchHint: '上班 ' + today.clockInText + ' · 下班 ' + today.clockOutText + ' · 共 ' + today.workMinutesText,
    });
  },

  async loadAttendance(silent) {
    if (!auth.getStaffUser()) {
      this.handleExpired();
      return;
    }
    const seq = (this._loadSeq || 0) + 1;
    this._loadSeq = seq;
    if (!silent) this.setData({ loading: true, loadError: '' });

    try {
      // limit=30：最近 30 条记录；汇总数字由后端按全部历史计算，不受这个条数影响。
      const result = await api.getAttendance({ limit: 30 });
      if (seq !== this._loadSeq) return;

      const todayView = result.today ? decorateRecord(result.today) : null;
      const rawRecords = result && Array.isArray(result.records) ? result.records : [];
      const summaryRaw = (result && result.summary) || {};
      const summary = {
        monthDays: Number(summaryRaw.monthDays) || 0,
        monthHoursText: minutesToHoursText(summaryRaw.monthMinutes),
        totalDays: Number(summaryRaw.totalDays) || 0,
        totalMinutesText: format.formatDuration(summaryRaw.totalMinutes || 0),
      };

      // 先更新汇总、列表与月份，再套用今日状态（其中会一并写入 today 与按钮文案）。
      this.setData({
        loading: false,
        loadError: '',
        hasLoaded: true,
        monthLabel: format.formatMonth(result.month),
        summary,
        records: rawRecords.map(decorateRecord),
        updatedText: format.formatTime(new Date()),
      });
      this.applyTodayState(todayView);
    } catch (error) {
      if (seq !== this._loadSeq) return;
      if (this.isAuthError(error)) {
        this.handleExpired();
        return;
      }
      if (silent && this.data.hasLoaded) {
        console.warn('[staff-attendance] 自动刷新失败：', error && error.message);
        return;
      }
      this.setData({
        loading: false,
        loadError: (error && error.message) || '考勤记录加载失败，请稍后重试',
      });
    }
  },

  async backgroundRefresh() {
    if (this.data.clocking || this._modalOpen) return;
    if (!auth.getStaffUser()) {
      this.handleExpired();
      return;
    }
    await this.loadAttendance(this.data.hasLoaded);
  },

  retryLoad() {
    this.loadAttendance(false);
  },

  manualRefresh() {
    if (this.data.clocking) return;
    this.loadAttendance(this.data.hasLoaded);
  },

  /**
   * 点击圆形打卡按钮。
   * 是否允许打卡以服务端查到的今日状态为准；本页只做一次确认，避免误触。
   */
  async onPunch() {
    if (this.data.clocking) return;
    const state = this.data.todayState;
    if (state === 'done') {
      ui.toast('今天已经完成上下班打卡啦');
      return;
    }
    const isClockIn = state === 'in';
    const nowText = format.formatDateTime(new Date());

    this._modalOpen = true;
    const confirmed = await ui.confirmModal({
      title: isClockIn ? '打上班卡？' : '打下班卡？',
      content: isClockIn
        ? '现在将记录你的上班时间：' + nowText + '。'
        : '现在将记录你的下班时间：' + nowText + '，并结算今天的工时。',
      confirmText: isClockIn ? '确认上班打卡' : '确认下班打卡',
      cancelText: '再等等',
    });
    this._modalOpen = false;
    if (!confirmed) return;
    await this.doClock(isClockIn ? 'in' : 'out');
  },

  /** 真正调用打卡接口；无论成功失败都以服务端最新考勤为准刷新页面。 */
  async doClock(type) {
    if (this.data.clocking) return;
    this.setData({ clocking: true });
    try {
      if (type === 'in') {
        await api.clockIn();
      } else {
        await api.clockOut();
      }
      ui.toastSuccess(type === 'in' ? '上班打卡成功，今天也加油' : '下班打卡成功，辛苦了');
      await this.loadAttendance(true);
    } catch (error) {
      if (this.isAuthError(error)) {
        this.setData({ clocking: false });
        this.handleExpired();
        return;
      }
      ui.toastError(error);
      // 例如另一台设备已经打过卡，本地状态过期：重新拉一次，把按钮更新成正确状态。
      await this.loadAttendance(true);
    } finally {
      this.setData({ clocking: false });
    }
  },
});
