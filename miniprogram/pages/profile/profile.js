/**
 * 个人资料页
 *
 * 顾客可以在这里查看账号信息，并修改：
 * - 昵称（下单时默认的取餐人姓名）；
 * - 手机号（下单时默认的联系电话）；
 * - 部门 / 工位（方便食堂核对，也方便自己记忆）。
 *
 * 保存成功后会把最新资料同步到本地会话缓存，这样“我的”页面和下次下单
 * 都能立即用上新资料，不需要重启小程序。
 */

const api = require('../../utils/api');
const session = require('../../utils/session');
const ui = require('../../utils/ui');

/** 手机号格式：中国大陆 11 位手机号。 */
const PHONE_PATTERN = /^1[3-9]\d{9}$/;

Page({
  data: {
    loading: true,
    errorText: '',
    user: null,
    form: {
      name: '',
      phone: '',
      department: '',
    },
    saving: false,
    dirty: false,
  },

  onLoad() {
    this.loadProfile(false);
  },

  onShow() {
    // 从其他页面回来时静默刷新；如果用户正在编辑（dirty），则不覆盖输入内容。
    if (this.data.loading || this.data.dirty) return;
    if (this.loadedOnce) this.loadProfile(true);
  },

  /** 从后端读取最新资料。 */
  async loadProfile(silent) {
    if (!silent) this.setData({ loading: true, errorText: '' });
    try {
      const user = await api.getCustomerMe();
      this.loadedOnce = true;
      this.applyUser(user);
    } catch (error) {
      console.warn('[个人资料] 加载失败：', error && error.message);
      if (silent && this.data.user) return; // 静默刷新失败时保留旧资料
      this.setData({
        loading: false,
        errorText: (error && error.message) || '资料加载失败，请稍后重试',
      });
    }
  },

  /** 把服务端资料填入页面，并记录一份“原始值”用于判断是否有改动。 */
  applyUser(user) {
    const safeUser = user || { name: '', phone: '', department: '', avatarText: '客', loginMode: 'device' };
    const form = {
      name: safeUser.name || '',
      phone: safeUser.phone || '',
      department: safeUser.department || '',
    };
    this.original = Object.assign({}, form);
    session.updateCustomerUser(safeUser);
    this.setData({
      loading: false,
      errorText: '',
      user: safeUser,
      form,
      dirty: false,
    });
  },

  /** 通用输入处理：更新表单并重新判断是否有未保存改动。 */
  updateField(field, value) {
    const form = Object.assign({}, this.data.form, { [field]: value });
    const original = this.original || { name: '', phone: '', department: '' };
    const dirty =
      form.name !== original.name || form.phone !== original.phone || form.department !== original.department;
    this.setData({ form, dirty });
  },

  onNameInput(event) {
    this.updateField('name', event.detail.value);
  },

  onPhoneInput(event) {
    // 手机号只保留数字，最多 11 位。
    this.updateField('phone', String(event.detail.value || '').replace(/\D/g, '').slice(0, 11));
  },

  onDepartmentInput(event) {
    this.updateField('department', event.detail.value);
  },

  /** 恢复为最近一次保存的内容。 */
  resetForm() {
    if (!this.original) return;
    this.setData({
      form: Object.assign({}, this.original),
      dirty: false,
    });
    ui.toast('已恢复为已保存的资料');
  },

  /** 校验并保存资料。 */
  async saveProfile() {
    if (this.data.saving) return;
    if (!this.data.dirty) {
      ui.toast('资料没有变化，无需保存');
      return;
    }
    const name = String(this.data.form.name || '').trim();
    const phone = String(this.data.form.phone || '').trim();
    const department = String(this.data.form.department || '').trim();

    if (name.length < 1 || name.length > 20) {
      ui.toast('昵称需要填写 1-20 个字');
      return;
    }
    if (phone && !PHONE_PATTERN.test(phone)) {
      ui.toast('请填写正确的 11 位手机号，或留空');
      return;
    }
    if (department.length > 30) {
      ui.toast('部门/工位最多填写 30 个字');
      return;
    }

    this.setData({ saving: true });
    try {
      const user = await api.updateCustomerProfile({ name, phone, department });
      this.applyUser(user);
      ui.toastSuccess('资料已保存');
    } catch (error) {
      console.warn('[个人资料] 保存失败：', error && error.code, error && error.message);
      ui.toastError(error);
    } finally {
      this.setData({ saving: false });
    }
  },

  /** 错误态：重新加载。 */
  retry() {
    this.loadProfile(false);
  },
});
