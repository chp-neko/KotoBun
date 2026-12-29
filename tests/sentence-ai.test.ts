import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SentenceAI } from '../electron/main/sentenceAI'

const vault = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'gnome_libsecret' as const,
  encryptString: (s: string) => Buffer.from(s).reverse(),
  decryptString: (b: Buffer) => b.reverse().toString(),
}
const cloud = { mode: 'cloud', baseUrl: 'https://example.invalid/v1', model: 'mock' }
const context = { current: '地味に気になる', before: ['窓口といえば'], after: [], selection: '地味に' }
const request = { config: cloud, id: '1', context, question: '这里什么意思', history: [] }
const secret = 'secret-for-test'
let dir: string, file: string, ai: SentenceAI
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'subtrainer-ai-'))
  file = join(dir, 'settings.json')
  ai = new SentenceAI(file, vault)
})
afterEach(() => {
  vi.unstubAllGlobals()
  rmSync(dir, { recursive: true, force: true })
})

it('绑定服务地址、加密存储、沿用密钥和清除设置', () => {
  expect(() => ai.set({ ...cloud, baseUrl: 'http://example.invalid' }, secret)).toThrow('HTTPS')
  expect(ai.set({ ...cloud, baseUrl: cloud.baseUrl + '/chat/completions' }, secret)).toEqual(cloud)
  expect(readFileSync(file, 'utf8')).not.toContain(secret)
  expect(new SentenceAI(file, vault).get()).toEqual(cloud)
  expect(() => ai.set({ ...cloud, baseUrl: 'https://other.invalid' })).toThrow('API Key')
  expect(ai.set({ ...cloud, model: 'next' })?.model).toBe('next')
  ai.set(null)
  expect(ai.get()).toBeNull()
  expect(() => new SentenceAI(file, { ...vault, isEncryptionAvailable: () => false }).set(cloud, secret)).toThrow('安全存储')
})

it('只发送选中内容、日文上下文和最近对话，限制输入和重定向', async () => {
  ai.set(cloud, secret)
  const post = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ choices: [{ message: { content: '有点儿在意' } }] }))
  vi.stubGlobal('fetch', post)
  const turn = { question: '是朴素吗', answer: '这里修饰动词。' }
  expect(await ai.ask(7, { ...request, context: { ...context, path: 'D:/video', zh: '翻译' }, history: [turn] })).toBe('有点儿在意')
  const [url, init] = post.mock.calls[0]
  expect(url).toBe(cloud.baseUrl + '/chat/completions')
  expect(init.redirect).toBe('error')
  expect(init.headers).toMatchObject({ Authorization: 'Bearer ' + secret })
  const messages = JSON.parse(String(init.body)).messages
  expect(messages.map((m: { role: string }) => m.role)).toEqual(['system','user','assistant','user'])
  expect(messages[1].content).toContain(context.before[0])
  expect(messages[2].content).toBe(turn.answer)
  expect(JSON.parse(messages[1].content.split('\n')[0])).toEqual({
    选中内容: context.selection, 前文: context.before, 当前台词: context.current, 后文: [],
  })
  expect(String(init.body)).not.toMatch(/video|secret-for-test/)
  await expect(ai.ask(7, { ...request, history: Array(4).fill(turn) })).rejects.toThrow('三轮')
  await expect(ai.ask(7, { ...request, question: 'a'.repeat(601) })).rejects.toThrow()
  expect(post).toHaveBeenCalledTimes(1)
})

it('本机请求无鉴权、不串用之前云端配置，支持按窗口和请求停止', async () => {
  ai.set(cloud, secret)
  const config = ai.set({ ...cloud, mode: 'local' })
  await expect(ai.ask(7, request)).rejects.toThrow('已更改')
  const post = vi.fn((_: string, init: RequestInit) => new Promise<Response>((_, reject) => {
    init.signal!.addEventListener('abort', () => reject(Error('aborted')))
  }))
  vi.stubGlobal('fetch', post)
  const pending = ai.ask(7, { ...request, config })
  const [url, init] = post.mock.calls[0]
  expect(url).toBe('http://127.0.0.1:11434/v1/chat/completions')
  expect(init.headers).not.toHaveProperty('Authorization')
  ai.cancel(8, '1')
  ai.cancel(7, '2')
  expect(init.signal!.aborted).toBe(false)
  ai.cancel(7, '1')
  await expect(pending).rejects.toThrow('停止')
})

it('不显示服务端返回的密钥或错误详情', async () => {
  ai.set(cloud, secret)
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(new Response(secret, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: secret } }] })))
  await expect(ai.ask(1, request)).rejects.toThrow(/^HTTP 401 · 服务未接受认证，请核对 API Key 和服务地址$/)
  await expect(ai.ask(1, request)).rejects.toThrow(/^未收到有效回答，请检查模型或重试$/)
})

it('仅查询已保存服务的模型列表，区分未列出、无权限和无效结果', async () => {
  const config = { ...cloud, model: 'gpt-6.2-astra' }
  ai.set(config, secret)
  const get = vi.fn()
    .mockResolvedValueOnce(Response.json({ data: [{ id: config.model }, { id: config.model }, { id: secret }, { id: '' }] }))
    .mockResolvedValueOnce(Response.json({ data: [{ id: 'other' }] }))
    .mockResolvedValueOnce(new Response(secret, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ error: secret }))
  vi.stubGlobal('fetch', get)
  await expect(ai.check({ ...config, baseUrl: 'https://other.invalid' })).rejects.toThrow('已更改')
  expect(get).not.toHaveBeenCalled()
  expect(await ai.check(config)).toEqual([config.model])
  expect(get.mock.calls[0][0]).toBe(cloud.baseUrl + '/models')
  expect(get.mock.calls[0][1]).toMatchObject({ method: 'GET', redirect: 'error', headers: { Authorization: 'Bearer ' + secret } })
  expect(get.mock.calls[0][1]).not.toHaveProperty('body')
  expect(await ai.check(config)).toEqual(['other'])
  await expect(ai.check(config)).rejects.toThrow(/^HTTP 403 · 服务拒绝访问，请核对密钥分组、接口权限及访问限制$/)
  await expect(ai.check(config)).rejects.toThrow('未返回兼容的模型列表')
})
