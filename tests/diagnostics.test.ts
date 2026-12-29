import { expect, it } from 'vitest'
import { describeProbe, SessionIssues } from '../electron/main/diagnostics'

it('summarises failures without storing payloads, raw errors or untrusted operation names', () => {
  const history = new SessionIssues()
  const secret = 'private-folder/片名.srt?token=confidential'
  history.record('video:register', Object.assign(new Error(secret), { code: 'ENOENT' }))
  history.record('video:prepare-subtitles', { code: 'ENOENT', message: secret })
  history.record('ai:ask', { code: secret, message: secret })
  history.record('dict:import', secret)
  history.record(secret, secret)
  expect(history.lines().join('\n')).not.toMatch(/private-folder|片名|confidential|token=/)
  expect(history.lines()).toContain('视频与字幕 · 找不到文件 × 2')
  expect(new SessionIssues().lines()).toEqual(['暂无记录'])
})

it('shows partial OCR failures and discards paths and unexpected tool output', () => {
  const data = { python: '3.12.10', ffmpeg: true, ja: false, zh: true, log: 'PRIVATE' }
  const report = describeProbe(JSON.stringify(data)).join('\n')
  expect(report).toContain('日文识别模型 未通过')
  expect(report).toContain('中文识别模型 正常')
  expect(report).not.toContain('PRIVATE')
  for (const raw of ['PRIVATE', 'null', '{}', JSON.stringify({ ...data, python: 'PRIVATE' }),
    JSON.stringify({ ...data, ja: 'PRIVATE' })]) {
    expect(describeProbe(raw).join()).not.toMatch(/PRIVATE|正常/)
  }
})
