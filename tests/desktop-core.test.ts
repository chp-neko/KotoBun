import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { mimeFor, parseRange, safeJoin } from '../electron/main/http'
import { profileDirectory } from '../electron/main/profile'
import {
  cleanQueryString,
  isAllowedExternalUrl,
  isPositiveInt,
  isTrustedUrl,
  isVideoPath,
  isZipPath,
} from '../electron/main/security'
import { VIDEO_HOST, VIDEO_SCHEME, VideoRegistry } from '../electron/main/video'

describe('KotoBun 用户目录', () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'kotobun-profile-')) })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  it('新安装和再次启动都使用 KotoBun', () => {
    const current = join(root, 'KotoBun')
    expect(profileDirectory(root)).toBe(current)
    mkdirSync(current)
    expect(profileDirectory(root)).toBe(current)
  })

  it('升级时沿用原目录，即使 Electron 已创建新目录，也允许指定独立测试目录', () => {
    const legacy = join(root, 'subtrainer')
    mkdirSync(legacy)
    expect(profileDirectory(root)).toBe(legacy)
    mkdirSync(join(root, 'KotoBun'))
    expect(profileDirectory(root)).toBe(legacy)
    expect(profileDirectory(root, join(root, 'test'))).toBe(join(root, 'test'))
  })
})

describe('parseRange（视频拖进度条）', () => {
  it('没有 Range 头：整个文件', () => {
    expect(parseRange(null, 1000)).toBeNull()
    expect(parseRange(undefined, 1000)).toBeNull()
    expect(parseRange('', 1000)).toBeNull()
  })

  it('常见写法', () => {
    expect(parseRange('bytes=0-', 1000)).toEqual({ start: 0, end: 999 })
    expect(parseRange('bytes=100-199', 1000)).toEqual({ start: 100, end: 199 })
    expect(parseRange('bytes=900-', 1000)).toEqual({ start: 900, end: 999 })
  })

  it('终点超出文件末尾：截到末尾，不报错', () => {
    expect(parseRange('bytes=900-5000', 1000)).toEqual({ start: 900, end: 999 })
  })

  it('后缀写法：取最后 N 个字节，N 比文件大时取整个文件', () => {
    expect(parseRange('bytes=-100', 1000)).toEqual({ start: 900, end: 999 })
    expect(parseRange('bytes=-5000', 1000)).toEqual({ start: 0, end: 999 })
  })

  it('起点在文件之外、终点比起点小、后缀为 0：非法（应返回 416）', () => {
    expect(parseRange('bytes=1000-', 1000)).toBe('invalid')
    expect(parseRange('bytes=5000-6000', 1000)).toBe('invalid')
    expect(parseRange('bytes=200-100', 1000)).toBe('invalid')
    expect(parseRange('bytes=-0', 1000)).toBe('invalid')
  })

  it('不认识的写法（多段范围、别的单位、乱写）：忽略，返回整个文件', () => {
    expect(parseRange('bytes=0-1,5-9', 1000)).toBeNull()
    expect(parseRange('items=0-5', 1000)).toBeNull()
    expect(parseRange('bytes=-', 1000)).toBeNull()
    expect(parseRange('bytes=a-b', 1000)).toBeNull()
  })

  it('超大的数字不会溢出', () => {
    expect(parseRange('bytes=99999999999999999999-', 1000)).toBe('invalid')
  })

  it('空文件：不处理范围', () => {
    expect(parseRange('bytes=0-', 0)).toBeNull()
  })
})

describe('safeJoin（防止路径穿越）', () => {
  const root = resolve('/data/app')

  it('正常路径拼到根目录下', () => {
    expect(safeJoin(root, '/dict/base.dat.gz')).toBe(join(root, 'dict', 'base.dat.gz'))
    expect(safeJoin(root, 'assets/index-abc.js')).toBe(join(root, 'assets', 'index-abc.js'))
    expect(safeJoin(root, '/%E7%8C%AB.png')).toBe(join(root, '猫.png'))
  })

  it('各种穿越写法一律拒绝', () => {
    const bad = [
      '/../etc/passwd',
      '/a/../../b',
      '/..',
      '/%2e%2e/secret',
      '/%2E%2E%2Fsecret',
      '/a/%2e%2e/%2e%2e/b',
      '/a\\..\\b',
      '/C:/Windows/win.ini',
      '/a/./b',
      '//evil',
      '/a//b',
      '/%00',
      '/a%00.png',
      '/%',
      '/%zz',
      '',
      '/',
    ]
    for (const p of bad) expect(safeJoin(root, p), p).toBeNull()
  })

  it('结果一定在根目录里面', () => {
    for (const p of ['/a', '/a/b/c', '/..a', '/a..b']) {
      const r = safeJoin(root, p)
      if (r !== null) expect(r.startsWith(root)).toBe(true)
    }
  })
})

describe('mimeFor', () => {
  it('常见类型，大小写不敏感', () => {
    expect(mimeFor('a.PNG')).toBe('image/png')
    expect(mimeFor('/x/y.mkv')).toBe('video/x-matroska')
    expect(mimeFor('a.js')).toContain('javascript')
  })

  it('kuromoji 词典的 .gz 必须是普通二进制，不能是 application/gzip', () => {
    expect(mimeFor('base.dat.gz')).toBe('application/octet-stream')
  })

  it('不认识的扩展名：保守地当二进制', () => {
    expect(mimeFor('x.unknown')).toBe('application/octet-stream')
    expect(mimeFor('noext')).toBe('application/octet-stream')
  })
})

describe('isTrustedUrl（只有我们自己的界面能调用接口）', () => {
  const dev = 'http://localhost:5173/'
  it('打包后的界面', () => {
    expect(isTrustedUrl('app://renderer/index.html', undefined)).toBe(true)
  })
  it('开发时的 vite 地址', () => {
    expect(isTrustedUrl('http://localhost:5173/', dev)).toBe(true)
    expect(isTrustedUrl('http://localhost:5173/some/page', dev)).toBe(true)
  })
  it('没有开发地址时，localhost 不可信', () => {
    expect(isTrustedUrl('http://localhost:5173/', undefined)).toBe(false)
  })
  it('其他来源全部不可信', () => {
    for (const u of ['https://evil.com/', 'app://other/index.html', 'file:///C:/x.html', 'http://localhost:5174/', 'http://localhost.evil.com:5173/', 'javascript:alert(1)', 'about:blank', '', undefined, 'not a url']) {
      expect(isTrustedUrl(u as string | undefined, dev), String(u)).toBe(false)
    }
  })
  it('开发地址写成什么都不会让不相关的页面变可信', () => {
    expect(isTrustedUrl('https://evil.com/', 'not a url')).toBe(false)
  })
})

describe('isAllowedExternalUrl（用系统浏览器打开链接）', () => {
  it('http 和 https', () => {
    expect(isAllowedExternalUrl('https://www.mojidict.com/searchText/%E7%8C%AB')).toBe(true)
    expect(isAllowedExternalUrl('http://example.com/')).toBe(true)
  })
  it('其他协议、带账号密码、过长、不是字符串：拒绝', () => {
    for (const u of [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,<script>',
      'ftp://x.com/',
      'subtrainer-video://v/abc',
      'ms-msdt:/id PCWDiagnostic',
      'https://user:pass@x.com/',
      'https://',
      '//evil.com',
      '',
      'x'.repeat(3000),
      42,
      null,
      undefined,
      {},
    ]) {
      expect(isAllowedExternalUrl(u), String(u).slice(0, 40)).toBe(false)
    }
  })
})

describe('路径检查', () => {
  const abs = process.platform === 'win32' ? 'C:\\data\\' : '/data/'
  it('词典包必须是绝对路径的 .zip', () => {
    expect(isZipPath(abs + 'a.zip')).toBe(true)
    expect(isZipPath(abs + 'A.ZIP')).toBe(true)
    for (const p of ['a.zip', '../a.zip', abs + 'a.exe', abs + 'a.zip.exe', abs + 'a\0.zip', '', 5, null]) expect(isZipPath(p as never)).toBe(false)
  })
  it('视频按扩展名放行', () => {
    expect(isVideoPath(abs + 'a.mkv')).toBe(true)
    expect(isVideoPath(abs + 'a.txt')).toBe(false)
    expect(isVideoPath('relative.mp4')).toBe(false)
  })
  it('正整数和查词字符串', () => {
    expect(isPositiveInt(3)).toBe(true)
    for (const n of [0, -1, 1.5, NaN, Infinity, '3', null, 2 ** 60]) expect(isPositiveInt(n as never)).toBe(false)
    expect(cleanQueryString('  猫 ')).toBe('猫')
    expect(cleanQueryString('x'.repeat(101))).toBeNull()
    expect(cleanQueryString(5)).toBeNull()
    expect(cleanQueryString(undefined)).toBeNull()
    expect(cleanQueryString('')).toBe('')
  })
})

describe('VideoRegistry', () => {
  let dir: string
  let reg: VideoRegistry
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'subtrainer-video-'))
    reg = new VideoRegistry()
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('登记存在的视频，得到随机编号和播放地址，之后能按编号取回路径', () => {
    const p = join(dir, '[1992] 探病.mp4')
    writeFileSync(p, 'x')
    const r = reg.register(p)
    expect(r.url).toBe(`${VIDEO_SCHEME}://${VIDEO_HOST}/${r.id}`)
    expect(r.name).toBe('[1992] 探病.mp4')
    expect(reg.resolve(r.id)).toBe(p)
    // 同一个文件登记两次，编号不同（编号不可预测）
    expect(reg.register(p).id).not.toBe(r.id)
  })

  it('没登记过的编号、猜出来的路径，取不到', () => {
    expect(reg.resolve('00000000-0000-0000-0000-000000000000')).toBeNull()
    expect(reg.resolve('../../etc/passwd')).toBeNull()
    expect(reg.resolve('')).toBeNull()
  })

  it('不是视频扩展名、文件不存在、是目录、相对路径：拒绝登记', () => {
    const txt = join(dir, 'secret.txt')
    writeFileSync(txt, 'x')
    expect(() => reg.register(txt)).toThrow(/受支持/)
    expect(() => reg.register(join(dir, 'missing.mp4'))).toThrow(/找不到/)
    mkdirSync(join(dir, 'folder.mp4'))
    expect(() => reg.register(join(dir, 'folder.mp4'))).toThrow(/找不到/)
    expect(() => reg.register('a.mp4')).toThrow()
    expect(() => reg.register(null)).toThrow()
    expect(reg.size).toBe(0)
  })

  it('登记太多时丢掉最早的，不会无限增长', () => {
    const p = join(dir, 'a.mp4')
    writeFileSync(p, 'x')
    const first = reg.register(p)
    for (let i = 0; i < 205; i++) reg.register(p)
    expect(reg.size).toBe(200)
    expect(reg.resolve(first.id)).toBeNull()
  })
})
