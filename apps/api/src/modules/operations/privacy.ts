// 按 Unicode 码点处理罕见姓氏，单字姓名不保留原字。
export function maskedName(name: string) {
  const [first, ...rest] = Array.from(name.trim())
  return rest.length ? first + '*'.repeat(rest.length) : '*'
}
