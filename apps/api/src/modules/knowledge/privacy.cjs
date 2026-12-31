// 只拦截常见的显式身份信息。上传者仍须对原件和图片完成脱敏。
exports.mayIdentifyPatient = (text) =>
  /(?:^|\D)\d{6}(?:19|20)\d{9}[\dXx](?!\d)|(?:身份证号|患者姓名|住院号|病案号)\s*[：:]\s*[\u4e00-\u9fffA-Za-z0-9]{2}/.test(
    text.normalize('NFKC'),
  )
