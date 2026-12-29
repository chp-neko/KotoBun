import { existsSync } from 'node:fs'
import { join } from 'node:path'

export function pythonExecutable(tools: string) {
  const venv = join(tools, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  return process.env.SUBTRAINER_PYTHON || (existsSync(venv) ? venv : 'python')
}
