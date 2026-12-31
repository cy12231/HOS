// 专用解析线程，只读传入的内存副本，不加载外部资源。
const { parentPort, workerData } = require('node:worker_threads')
const { promisify } = require('node:util')
const { once } = require('node:events')
const { crc32 } = require('node:zlib')
const sax = require('sax')
const zip = require('yauzl')
const { getDocumentProxy } = require('unpdf')
const { mayIdentifyPatient } = require('./privacy.cjs')
const data = Buffer.from(workerData.buffer)
const fail = (message) => {
  throw new RangeError(message)
}
const decoder = new TextDecoder('utf-8', { fatal: true })
const active = '检测到脚本、外部资源或嵌入程序，请上传纯文档'
globalThis.fetch = async () => fail(active)

async function docx() {
  const archive = await promisify(zip.fromBuffer)(data, {
    lazyEntries: true,
    strictFileNames: true,
  })
  if (archive.entryCount > 1200) fail('文档内部文件过多')
  const names = new Set()
  let total = 0,
    body = '',
    types = false,
    seenRoot = false
  const next = () => {
    const e = once(archive, 'entry')
    archive.readEntry()
    return e
  }
  try {
    for (let i = 0; i < archive.entryCount; i++) {
      const [entry] = await next()
      const name = entry.fileName
      total += entry.uncompressedSize
      if (names.has(name) || total > 64 * 1024 * 1024 || entry.uncompressedSize > 16 * 1024 * 1024)
        fail('文档解压大小超限或有重复文件')
      names.add(name)
      if (entry.isEncrypted()) fail('不支持加密文档')
      if (/vbaProject|activeX|embeddings\/|\.exe$|\.js$|\.html?$|\.svg$|\.bin$/i.test(name))
        fail(active)
      if (!name.endsWith('.xml') && !name.endsWith('.rels')) continue
      const input = await promisify(archive.openReadStream.bind(archive))(entry)
      const chunks = []
      for await (const chunk of input) chunks.push(chunk)
      const bytes = Buffer.concat(chunks)
      if (crc32(bytes) !== entry.crc32) fail('文档校验失败，请重新导出')
      const xml = decoder.decode(bytes)
      if (/<!DOCTYPE|<!ENTITY|macroEnabled/i.test(xml)) fail(active)
      const parser = sax.parser(true)
      let inside = false
      parser.onopentag = ({ name: node, attributes: a }) => {
        if (
          a.TargetMode?.toLowerCase() === 'external' ||
          /:(altChunk|object|oleObject|instrText)$/i.test(node)
        )
          fail(active)
        if (
          name === '[Content_Types].xml' &&
          a.PartName === '/word/document.xml' &&
          a.ContentType ===
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
        )
          types = true
        if (name === 'word/document.xml') {
          if (node === 'w:document') seenRoot = true
          if (node === 'w:t') inside = true
        }
      }
      parser.ontext = (value) => {
        if (inside) body += value
      }
      parser.onclosetag = (node) => {
        if (node === 'w:t') inside = false
        if (node === 'w:p' && name === 'word/document.xml') body += '\n'
      }
      parser.write(xml).close()
    }
  } finally {
    archive.close()
  }
  if (!types || !seenRoot) fail('缺少有效的 DOCX 文档正文或格式声明')
  return body
}
async function pdf() {
  if (!data.subarray(0, 5).equals(Buffer.from('%PDF-')) || !data.subarray(-1024).includes('%%EOF'))
    fail('文件与 PDF 格式不符')
  const raw = data.toString('latin1')
  if (/\/Encrypt\b/.test(raw)) fail('不支持加密文档')
  if (/\/(?:JavaScript|JS|Launch|OpenAction|EmbeddedFile|RichMedia|XFA|SubmitForm)\b/.test(raw))
    fail(active)
  const doc = await getDocumentProxy(Uint8Array.from(data), {
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
    stopAtErrors: true,
    verbosity: 0,
  })
  try {
    if (doc.numPages > 500) fail('单份文档最多 500 页')
    if ((await doc.getAttachments()) || (await doc.getJSActions())) fail(active)
    let text = ''
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i)
      if (await page.getJSActions()) fail(active)
      const pageText = await page.getTextContent()
      if (workerData.locator) text += '【HOS页码:' + i + '】\n'
      for (const part of pageText.items)
        if ('str' in part) text += part.str + (part.hasEOL ? '\n' : ' ')
      text += '\n'
      if (text.length > 10000000) fail('文档文字过多，请分拆后上传')
      page.cleanup()
    }
    if (!text.trim()) fail('未提取到文字，请勿上传无文字扫描件')
    return text
  } finally {
    await doc.destroy()
  }
}
async function inspect() {
  const ext = workerData.ext
  if (ext === 'docx' && data.readUInt32LE(0) !== 0x04034b50) fail('加密文档或文件与 DOCX 格式不符')
  const value = ext === 'docx' ? await docx() : ext === 'pdf' ? await pdf() : decoder.decode(data)
  if (!value.trim()) fail('文档不能为空')
  if (
    /^(?:%PDF-|PK\x03\x04|MZ\x90)|[\x00-\x08\x0b\x0e-\x1f]|<\s*(?:script|iframe|object|html|embed|svg)\b|javascript\s*:/i.test(
      value.trim(),
    )
  )
    fail('不支持二进制文件、网页或活动脚本')
  if (mayIdentifyPatient(value)) fail('检测到可能识别患者的信息，请脱敏后再上传')
  const limit = Number(workerData.previewLimit || 200000)
  return (
    value.trim().slice(0, limit) +
    (value.length > limit ? '\n（预览仅显示前 ' + limit + ' 字）' : '')
  )
}
inspect()
  .then((text) => parentPort.postMessage({ text }))
  .catch((e) =>
    parentPort.postMessage({
      error:
        e instanceof RangeError && /^[\u4e00-\u9fff]/.test(e.message)
          ? e.message
          : e.name === 'PasswordException'
            ? '不支持加密文档'
            : '无法读取文件，请检查格式、文件完整性及文本编码（仅支持 UTF-8）',
    }),
  )
