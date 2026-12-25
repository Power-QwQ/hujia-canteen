/**
 * 员工修改密码页
 *
 * 从员工工作台进入，需要先登录员工账号。
 * 表单包含：当前密码、新密码、确认新密码。
 * 规则与后端保持一致：新密码 8-64 位，必须同时包含字母和数字，且不能与当前密码相同。
 *
 * 安全约定：
 * - 页面只在本地做第一道校验，最终是否通过以后端为准；
 * - 修改成功后当前设备保持登录，其他设备上的员工会话会被后端注销；
 * - 服务端不会返回密码，本页也不把密码写入任何本地缓存。
 */

const api = require('../../utils/api');
const auth = require('../../utils/auth');
const ui = require('../../utils/ui');

/** 与后端 passwordProblem 相同的密码强度规则。 */
function passwordRule(value) {
  return {
    length: value.length >= 8 && value.length <= 64,
    letter: /[A-Za-z]/.test(value),
    digit: /\d/.test(value),
  };
}

Page({
  data: {
    // 三个输入框与各自的“显示/隐藏”开关
    oldPassword: '',
    newPassword: '',
    confirmPassword: '',
    showOld: false,
    showNew: false,
    showConfirm: false,
    focusField: '',

    // 各字段的错误提示
    oldError: '',
    newError: '',
    confirmError: '',

    // 新密码规则实时检查结果（用于输入框下方的规则提示）
    newRuleLength: false,
    newRuleLetter: false,
    newRuleDigit: false,
    newRuleDifferent: false,

    submitting: false,
  },

  onShow() {
    if (!auth.getStaffUser()) {
      this.redirectToStaffLogin();
    }
  },

  redirectToStaffLogin() {
    if (this._redirecting) return;
    this._redirecting = true;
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

  isAuthError(error) {
    if (!error) return false;
    return error.status === 401 || error.code === 'UNAUTHORIZED' || error.code === 'TOKEN_EXPIRED';
  },

  handleExpired() {
    if (this._expiredShown) return;
    this._expiredShown = true;
    wx.showModal({
      title: '登录已过期',
      content: '请重新登录员工账号后再修改密码。顾客点餐不受影响。',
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

  /** 输入框内容变化时，同步数据、清掉对应错误提示，并刷新新密码规则。 */
  onFieldInput(event) {
    const field = event.currentTarget.dataset.field;
    if (!field) return;
    const value = event.detail.value || '';
    const nextOld = field === 'oldPassword' ? value : this.data.oldPassword;
    const nextNew = field === 'newPassword' ? value : this.data.newPassword;
    const rule = passwordRule(nextNew);

    const patch = {};
    patch[field] = value;
    patch.newRuleLength = rule.length;
    patch.newRuleLetter = rule.letter;
    patch.newRuleDigit = rule.digit;
    patch.newRuleDifferent = nextNew.length > 0 && nextNew !== nextOld;

    // 用户正在修改某个字段时，先收起该字段的旧错误，提交时再统一校验。
    if (field === 'oldPassword') patch.oldError = '';
    if (field === 'newPassword') {
      patch.newError = '';
      patch.confirmError = '';
    }
    if (field === 'confirmPassword') patch.confirmError = '';
    this.setData(patch);
  },

  onFieldFocus(event) {
    this.setData({ focusField: event.currentTarget.dataset.field || '' });
  },

  onFieldBlur() {
    if (this.data.focusField) this.setData({ focusField: '' });
  },

  /** 切换某个密码框的明文/密文显示。 */
  toggleShow(event) {
    const target = event.currentTarget.dataset.target;
    if (target !== 'showOld' && target !== 'showNew' && target !== 'showConfirm') return;
    const patch = {};
    patch[target] = !this.data[target];
    this.setData(patch);
  },

  /**
   * 提交修改。
   * 1. 本地校验必填项、长度、复杂度、两次输入是否一致；
   * 2. 弹确认框提醒“其他设备会退出登录”；
   * 3. 调用后端；422 类业务错误精确显示在对应输入框下方。
   */
  async onSubmit() {
    if (this.data.submitting || this._modalOpen) return;
    const oldPassword = this.data.oldPassword;
    const newPassword = this.data.newPassword;
    const confirmPassword = this.data.confirmPassword;

    let oldError = '';
    let newError = '';
    let confirmError = '';

    if (!oldPassword) {
      oldError = '请输入当前密码';
    }
    if (!newPassword) {
      newError = '请输入新密码';
    } else {
      const rule = passwordRule(newPassword);
      if (!rule.length) {
        newError = '新密码长度需在 8 到 64 位之间';
      } else if (!rule.letter || !rule.digit) {
        newError = '新密码需要同时包含字母和数字';
      } else if (newPassword === oldPassword) {
        newError = '新密码不能与当前密码相同';
      }
    }
    if (!confirmPassword) {
      confirmError = '请再次输入新密码';
    } else if (confirmPassword !== newPassword) {
      confirmError = '两次输入的新密码不一致';
    }

    if (oldError || newError || confirmError) {
      this.setData({ oldError, newError, confirmError });
      return;
    }

    this._modalOpen = true;
    const confirmed = await ui.confirmModal({
      title: '确认修改密码？',
      content: '修改后，其他设备上的员工账号将退出登录，需要用新密码重新登录；当前手机保持登录。',
      confirmText: '确认修改',
      cancelText: '再检查一下',
    });
    this._modalOpen = false;
    if (!confirmed) return;

    this.setData({ submitting: true });
    try {
      await api.changeStaffPassword({ oldPassword, newPassword });
      // 成功后立刻清空密码，避免页面停留在后台时仍保留敏感内容。
      this.setData({
        oldPassword: '',
        newPassword: '',
        confirmPassword: '',
        showOld: false,
        showNew: false,
        showConfirm: false,
        newRuleLength: false,
        newRuleLetter: false,
        newRuleDigit: false,
        newRuleDifferent: false,
        submitting: false,
      });
      wx.showModal({
        title: '密码修改成功',
        content: '当前设备保持登录，其他设备需要使用新密码重新登录。',
        showCancel: false,
        confirmText: '返回工作台',
        confirmColor: '#C44820',
        complete: () => {
          wx.navigateBack({
            delta: 1,
            fail: () => {
              wx.switchTab({ url: '/pages/staff/staff' });
            },
          });
        },
      });
    } catch (error) {
      this.setData({ submitting: false });
      if (this.isAuthError(error)) {
        this.handleExpired();
        return;
      }
      const code = error && error.code;
      const message = (error && error.message) || '密码修改失败，请稍后重试';
      if (code === 'WRONG_OLD_PASSWORD') {
        this.setData({ oldError: message });
        return;
      }
      if (code === 'WEAK_PASSWORD' || code === 'SAME_PASSWORD' || code === 'INVALID_PASSWORD') {
        this.setData({ newError: message });
        return;
      }
      ui.toast(message);
    }
  },
});
