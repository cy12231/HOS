/* global exports */
// 仅限医院用户的登录密码，服务连接凭据使用各自的配置。
const min = 6
const max = 18
exports.passwordRange = min + ' 至 ' + max + ' 位'
exports.passwordError = '密码需为 ' + exports.passwordRange + '，不能全为空格'
exports.validPassword = (value) =>
  typeof value === 'string' && value.length >= min && value.length <= max && !!value.trim()

// 旧版账号只能用超长的原密码验证身份，并在同一请求中换新。
exports.needsPasswordUpgrade = (value) =>
  typeof value === 'string' && value.length > max && value.length <= 128
