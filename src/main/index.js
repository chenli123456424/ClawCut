const { app, BrowserWindow, ipcMain, dialog } = require('electron')
const path = require('path')
const fs = require('fs')
const { execFile, spawn } = require('child_process')
const { buildMenu } = require('./menu')

// 持久化语言设置到本地文件
const settingsPath = path.join(app.getPath('userData'), 'settings.json')

function withDefaults(raw = {}) {
  return {
    lang: raw.lang || 'zh',
    selectedDraftPath: raw.selectedDraftPath || '',
    draftRoot: raw.draftRoot || '',
  }
}

function getDraftRootCandidates() {
  const userHome = app.getPath('home')
  const appData = process.env.APPDATA || ''
  const localAppData = process.env.LOCALAPPDATA || ''

  return [
    path.join(userHome, 'AppData', 'Local', 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft'),
    path.join(localAppData, 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft'),
    path.join(appData, 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft'),
    path.join(userHome, 'Documents', 'JianyingPro Drafts'),
  ].filter(Boolean)
}

function resolveDraftRoot() {
  if (settings.draftRoot && fs.existsSync(settings.draftRoot)) return settings.draftRoot
  return getDraftRootCandidates().find(candidate => fs.existsSync(candidate)) || ''
}

function listDrafts() {
  const root = resolveDraftRoot()
  if (!root) return { root: '', drafts: [], selectedDraftPath: settings.selectedDraftPath }

  const entries = fs.readdirSync(root, { withFileTypes: true })
  const drafts = entries
    .filter(entry => entry.isDirectory())
    .map(entry => {
      const draftDir = path.join(root, entry.name)
      const draftFile = path.join(draftDir, 'draft_content.json')
      if (!fs.existsSync(draftFile)) return null

      const stat = fs.statSync(draftDir)
      return {
        name: entry.name,
        path: draftDir,
        updatedAt: stat.mtimeMs,
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.updatedAt - a.updatedAt)

  return { root, drafts, selectedDraftPath: settings.selectedDraftPath }
}

const openClawCommands = [
  {
    id: 'install-openclaw',
    label: 'Install OpenClaw (Script)',
    command: 'iwr -useb https://openclaw.ai/install.ps1 | iex',
  },
  {
    id: 'doctor-openclaw',
    label: 'Run Doctor',
    command: 'openclaw doctor',
  },
  {
    id: 'gateway-start',
    label: 'Start Gateway',
    command: 'openclaw gateway start',
  },
  {
    id: 'gateway-restart',
    label: 'Restart Gateway',
    command: 'openclaw gateway restart',
  },
  {
    id: 'gateway-probe',
    label: 'Probe Gateway',
    command: 'openclaw gateway probe',
  },
  {
    id: 'gateway-logs',
    label: 'Follow Logs',
    command: 'openclaw logs --follow',
  },
]

let openClawProcess = null
let workspaceAgentProcess = null
let openClawBinaryPath = null
let openClawRecoveryPromise = null
let openClawReadyUntil = 0
let openClawRetryTimer = null
let openClawRetryCount = 0
let openClawTerminalSession = null
let openClawTerminalProbeArmed = false
let openClawTerminalProbeOutput = ''
let openClawRuntimeStatus = {
  state: 'unknown',
  message: 'not checked',
  updatedAt: Date.now(),
}

function canSendToWindow() {
  return !!(
    win
    && !win.isDestroyed()
    && win.webContents
    && !win.webContents.isDestroyed()
  )
}

function safeSend(channel, payload) {
  if (!canSendToWindow()) return
  win.webContents.send(channel, payload)
}

function updateOpenClawRuntimeStatus(state, message) {
  openClawRuntimeStatus = {
    state,
    message,
    updatedAt: Date.now(),
  }

  safeSend('openclaw-runtime-status', openClawRuntimeStatus)

  if (state === 'ready') {
    // Cache readiness for a short period to avoid heavy checks on every message.
    openClawReadyUntil = Date.now() + 120000
    if (openClawRetryTimer) {
      clearInterval(openClawRetryTimer)
      openClawRetryTimer = null
    }
  }

  if (state === 'error' || state === 'not-installed') {
    openClawReadyUntil = 0
  }
}

function inspectTerminalProbeOutput(chunkText) {
  if (!openClawTerminalProbeArmed) return

  openClawTerminalProbeOutput += String(chunkText || '')
  const text = openClawTerminalProbeOutput.toLowerCase()

  if (text.includes('reachable: yes')) {
    updateOpenClawRuntimeStatus('ready', 'gateway reachable (manual probe)')
    sendOpenClawRecoveryStatus('[recovery] gateway reachable via manual probe', 'info')
    openClawTerminalProbeArmed = false
    openClawTerminalProbeOutput = ''
    return
  }

  if (text.includes('reachable: no')) {
    updateOpenClawRuntimeStatus('error', 'gateway unreachable (manual probe)')
    openClawTerminalProbeArmed = false
    openClawTerminalProbeOutput = ''
    return
  }

  if (openClawTerminalProbeOutput.length > 20000) {
    openClawTerminalProbeOutput = openClawTerminalProbeOutput.slice(-8000)
  }
}

function sendOpenClawOutput(text, stream = 'stdout') {
  if (!text) return
  safeSend('openclaw-output', { stream, text })
}

function sendOpenClawRecoveryStatus(text, level = 'info') {
  if (!text) return
  safeSend('openclaw-recovery-status', { text, level })
}

function sendWorkspaceAgentOutput(text, stream = 'stdout') {
  if (!text) return
  safeSend('workspace-agent-output', { stream, text })
}

function getOpenClawBinaryCandidates() {
  const appData = process.env.APPDATA || ''
  const localAppData = process.env.LOCALAPPDATA || ''
  const userHome = app.getPath('home') || process.env.USERPROFILE || ''
  const userNpmBin = userHome ? path.join(userHome, 'AppData', 'Roaming', 'npm') : ''

  return [
    openClawBinaryPath,
    'openclaw',
    'openclaw.cmd',
    'openclaw.ps1',
    appData ? path.join(appData, 'npm', 'openclaw.cmd') : '',
    appData ? path.join(appData, 'npm', 'openclaw.ps1') : '',
    appData ? path.join(appData, 'npm', 'openclaw') : '',
    userNpmBin ? path.join(userNpmBin, 'openclaw.cmd') : '',
    userNpmBin ? path.join(userNpmBin, 'openclaw.ps1') : '',
    localAppData ? path.join(localAppData, 'Programs', 'nodejs', 'openclaw.cmd') : '',
  ].filter(Boolean)
}

function resolveOpenClawBinary() {
  const candidates = getOpenClawBinaryCandidates()
  for (const candidate of candidates) {
    if (candidate === 'openclaw' || candidate === 'openclaw.cmd' || candidate === 'openclaw.ps1') continue
    if (fs.existsSync(candidate)) {
      openClawBinaryPath = candidate
      return candidate
    }
  }

  openClawBinaryPath = 'openclaw'
  return 'openclaw'
}

function spawnOpenClaw(args, options = {}) {
  const bin = resolveOpenClawBinary()
  const env = buildOpenClawEnv()
  const baseOptions = {
    windowsHide: true,
    env,
    cwd: process.cwd(),
    shell: false,
    ...options,
  }

  if (process.platform === 'win32' && typeof bin === 'string' && bin.toLowerCase().endsWith('.ps1')) {
    const pwsh = resolvePowerShellBinary()
    return spawn(pwsh, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', bin, ...args], baseOptions)
  }

  return spawn(bin, args, baseOptions)
}

function resolvePowerShellBinary() {
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows'
  const candidates = [
    path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    path.join(systemRoot, 'Sysnative', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    'powershell.exe',
  ]

  for (const candidate of candidates) {
    if (candidate.endsWith('.exe') && candidate.includes('\\') && fs.existsSync(candidate)) {
      return candidate
    }

    if (candidate === 'powershell.exe') return candidate
  }

  return 'powershell.exe'
}

function sanitizeEnv(rawEnv) {
  const sanitized = {}
  Object.entries(rawEnv || {}).forEach(([key, value]) => {
    if (!key || key.includes('=')) return
    sanitized[key] = value == null ? '' : String(value)
  })
  return sanitized
}

function getNodePathCandidates() {
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files'
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
  const localAppData = process.env.LOCALAPPDATA || ''
  const nvmSymlink = process.env.NVM_SYMLINK || ''

  return [
    nvmSymlink,
    path.join(programFiles, 'nodejs'),
    path.join(programFilesX86, 'nodejs'),
    localAppData ? path.join(localAppData, 'Programs', 'nodejs') : '',
  ].filter(Boolean)
}

function buildOpenClawEnv() {
  const sourceEnv = sanitizeEnv(process.env)
  const env = {}
  // Windows 环境变量键大小写不敏感，去重后避免 PATH/Path 冲突导致 spawn 异常。
  const keyMap = new Map()
  Object.entries(sourceEnv).forEach(([key, value]) => {
    keyMap.set(key.toLowerCase(), { key, value })
  })
  keyMap.forEach((entry) => {
    env[entry.key] = entry.value
  })

  const appData = process.env.APPDATA || ''
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows'
  const npmBin = appData ? path.join(appData, 'npm') : ''
  const rawPath = env.PATH || env.Path || process.env.PATH || process.env.Path || ''
  const pathParts = rawPath
    .split(';')
    .map(part => part.trim())
    .filter(Boolean)

  const appendIfExists = (candidate) => {
    if (!candidate) return
    if (!fs.existsSync(candidate)) return
    if (pathParts.some(part => part.toLowerCase() === candidate.toLowerCase())) return
    pathParts.push(candidate)
  }

  appendIfExists(npmBin)
  getNodePathCandidates().forEach(appendIfExists)
  appendIfExists(path.join(systemRoot, 'System32'))
  appendIfExists(path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0'))
  appendIfExists(path.join(systemRoot, 'System32', 'Wbem'))
  appendIfExists(systemRoot)

  if (process.platform === 'win32') {
    env.Path = pathParts.join(';')
    delete env.PATH
  } else {
    env.PATH = pathParts.join(';')
  }

  if (!env.SystemRoot && process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot
  if (!env.ComSpec && process.env.ComSpec) env.ComSpec = process.env.ComSpec

  return env
}

function runOpenClawCliOnce(args, timeoutMs = 180000) {
  return new Promise((resolve) => {
    let proc
    try {
      proc = spawnOpenClaw(args, {
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      resolve({ ok: false, code: -1, error: error.message, stdout: '', stderr: '' })
      return
    }

    let stdoutText = ''
    let stderrText = ''
    let finished = false

    const finish = (result) => {
      if (finished) return
      finished = true
      resolve(result)
    }

    const timer = setTimeout(() => {
      try {
        proc.kill()
      } catch {}
      finish({ ok: false, code: -1, error: `timeout after ${timeoutMs}ms`, stdout: stdoutText, stderr: stderrText })
    }, timeoutMs)

    proc.stdout.on('data', (buf) => {
      stdoutText += buf.toString('utf8')
    })

    proc.stderr.on('data', (buf) => {
      stderrText += buf.toString('utf8')
    })

    proc.on('error', (error) => {
      clearTimeout(timer)
      finish({ ok: false, code: -1, error: error.message, stdout: stdoutText, stderr: stderrText })
    })

    proc.on('close', (code) => {
      clearTimeout(timer)
      finish({ ok: code === 0, code: typeof code === 'number' ? code : -1, stdout: stdoutText, stderr: stderrText })
    })
  })
}

function hasSchtasksEnoent(result) {
  const text = `${result?.stdout || ''}\n${result?.stderr || ''}\n${result?.error || ''}`.toLowerCase()
  return text.includes('spawn schtasks enoent')
}

function runSchtasksRunGatewayTask() {
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows'
  const schtasksPath = path.join(systemRoot, 'System32', 'schtasks.exe')

  return new Promise((resolve) => {
    execFile(
      schtasksPath,
      ['/Run', '/TN', 'OpenClaw Gateway'],
      { windowsHide: true, env: buildOpenClawEnv() },
      (error, stdout, stderr) => {
        if (error) {
          resolve({ ok: false, error: error.message, stdout: stdout || '', stderr: stderr || '' })
          return
        }
        resolve({ ok: true, stdout: stdout || '', stderr: stderr || '' })
      },
    )
  })
}

async function checkOpenClawInstalledViaPowerShell() {
  const versionResult = await runPowerShellAndReadStdout('openclaw --version')
  const output = `${versionResult.stdout || ''}\n${versionResult.stderr || ''}`.trim()
  if (!output) {
    return { ok: false, error: versionResult.error || 'no output from openclaw --version' }
  }

  const notFoundHint = /not recognized|cannot find|commandnotfound/i.test(output)
  if (notFoundHint) {
    return { ok: false, error: output }
  }

  return { ok: true, output }
}

async function ensureOpenClawReady(source = 'auto') {
  if (openClawRuntimeStatus.state === 'ready') {
    openClawReadyUntil = Date.now() + 600000
    return { ok: true, cached: true }
  }

  if (Date.now() < openClawReadyUntil) {
    return { ok: true, cached: true }
  }

  if (openClawRecoveryPromise) return openClawRecoveryPromise

  const recoveryFlow = async () => {
    updateOpenClawRuntimeStatus('recovering', `trigger: ${source}`)
    sendOpenClawRecoveryStatus(`[recovery] trigger: ${source}`)

    const versionCheck = await runOpenClawCliOnce(['--version'], 10000)
    if (!versionCheck.ok) {
      const psVersionCheck = await checkOpenClawInstalledViaPowerShell()
      if (!psVersionCheck.ok) {
        sendOpenClawRecoveryStatus('[recovery] openclaw not installed or not found in PATH', 'error')
        updateOpenClawRuntimeStatus('not-installed', 'openclaw not installed')
        return { ok: false, error: versionCheck.error || psVersionCheck.error || 'openclaw not installed' }
      }

      sendOpenClawRecoveryStatus('[recovery] openclaw detected by PowerShell fallback')
    }

    const probeReachable = async () => {
      const probe = await runOpenClawCliOnce(['gateway', 'probe'], 12000)
      const probeText = `${probe.stdout || ''}\n${probe.stderr || ''}`.toLowerCase()
      const reachable = /reachable:\s*yes/.test(probeText)
      return { reachable, probe }
    }

    sendOpenClawRecoveryStatus('[recovery] step 1/4: probing gateway reachability')
    const firstProbe = await probeReachable()
    if (firstProbe.reachable) {
      sendOpenClawRecoveryStatus('[recovery] gateway reachable, openclaw ready')
      updateOpenClawRuntimeStatus('ready', 'gateway reachable')
      return { ok: true }
    }

    sendOpenClawRecoveryStatus('[recovery] step 2/5: gateway start')
    const gatewayStartResult = await runOpenClawCliOnce(['gateway', 'start'], 30000)
    if (!gatewayStartResult.ok && hasSchtasksEnoent(gatewayStartResult)) {
      sendOpenClawRecoveryStatus('[recovery] schtasks missing in openclaw env, fallback to absolute schtasks.exe', 'warn')
      await runSchtasksRunGatewayTask()
    }

    const secondProbe = await probeReachable()
    if (secondProbe.reachable) {
      sendOpenClawRecoveryStatus('[recovery] gateway started and reachable')
      updateOpenClawRuntimeStatus('ready', 'gateway started')
      return { ok: true }
    }

    sendOpenClawRecoveryStatus('[recovery] step 3/5: run openclaw doctor', 'warn')
    await runOpenClawCliOnce(['doctor'], 90000)

    sendOpenClawRecoveryStatus('[recovery] step 4/5: gateway restart')
    const gatewayRestartResult = await runOpenClawCliOnce(['gateway', 'restart'], 30000)
    if (!gatewayRestartResult.ok && hasSchtasksEnoent(gatewayRestartResult)) {
      sendOpenClawRecoveryStatus('[recovery] gateway restart failed by schtasks ENOENT, fallback to absolute schtasks.exe', 'warn')
      await runSchtasksRunGatewayTask()
    }

    sendOpenClawRecoveryStatus('[recovery] step 5/5: final probe')
    const finalProbe = await probeReachable()
    if (finalProbe.reachable) {
      sendOpenClawRecoveryStatus('[recovery] openclaw ready')
      updateOpenClawRuntimeStatus('ready', 'gateway reachable after doctor/restart')
      return { ok: true }
    }

    sendOpenClawRecoveryStatus('[recovery] gateway still unreachable. Run: openclaw gateway probe ; openclaw logs --follow', 'error')
    updateOpenClawRuntimeStatus('error', 'gateway unreachable after doctor/restart')
    return { ok: false, error: 'gateway unreachable after doctor/restart' }
  }

  openClawRecoveryPromise = (async () => {
    try {
      const result = await recoveryFlow()
      if (!result?.ok && openClawRuntimeStatus.state === 'recovering') {
        updateOpenClawRuntimeStatus('error', result.error || 'recovery failed')
        sendOpenClawRecoveryStatus(`[recovery] failed: ${result.error || 'unknown error'}`, 'error')
      }
      return result
    } catch (error) {
      const message = error?.message || 'recovery crashed'
      updateOpenClawRuntimeStatus('error', message)
      sendOpenClawRecoveryStatus(`[recovery] failed: ${message}`, 'error')
      return { ok: false, error: message }
    } finally {
      openClawRecoveryPromise = null
    }
  })()

  return openClawRecoveryPromise
}

function scheduleOpenClawAutoRetry() {
  if (openClawRetryTimer) return

  openClawRetryCount = 0
  openClawRetryTimer = setInterval(async () => {
    if (openClawRuntimeStatus.state === 'ready') {
      clearInterval(openClawRetryTimer)
      openClawRetryTimer = null
      return
    }

    if (openClawRetryCount >= 3) {
      clearInterval(openClawRetryTimer)
      openClawRetryTimer = null
      return
    }

    openClawRetryCount += 1
    await ensureOpenClawReady(`startup-retry-${openClawRetryCount}`)
  }, 20000)
}

function stripAnsi(text) {
  return String(text || '').replace(/\u001b\[[0-9;]*m/g, '')
}

function tryParseJsonFromText(text) {
  const cleaned = stripAnsi(text).trim()
  if (!cleaned) return null

  try {
    return JSON.parse(cleaned)
  } catch {}

  const firstObj = cleaned.indexOf('{')
  const lastObj = cleaned.lastIndexOf('}')
  if (firstObj >= 0 && lastObj > firstObj) {
    const jsonSlice = cleaned.slice(firstObj, lastObj + 1)
    try {
      return JSON.parse(jsonSlice)
    } catch {}
  }

  const lines = cleaned
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)

  for (const line of lines) {
    if (!line.startsWith('{') || !line.endsWith('}')) continue
    try {
      return JSON.parse(line)
    } catch {}
  }

  return null
}

function firstNonEmptyText(candidates) {
  for (const item of candidates) {
    const text = typeof item === 'string' ? item.trim() : ''
    if (text) return text
  }
  return ''
}

function extractReplyTextFromParsed(parsed) {
  if (!parsed || typeof parsed !== 'object') return ''

  const payloadTexts = Array.isArray(parsed.payloads)
    ? parsed.payloads
      .map(item => {
        if (!item || typeof item !== 'object') return ''
        if (typeof item.text === 'string') return item.text
        if (typeof item.content === 'string') return item.content
        if (Array.isArray(item.content)) {
          return item.content
            .map(part => (typeof part?.text === 'string' ? part.text : ''))
            .filter(Boolean)
            .join('\n')
        }
        return ''
      })
      .filter(Boolean)
    : []

  return firstNonEmptyText([
    ...payloadTexts,
    parsed.reply?.text,
    parsed.response?.text,
    parsed.message?.text,
    parsed.message?.content,
    parsed.output?.text,
    parsed.output_text,
    parsed.text,
  ])
}

function runWorkspaceAgent(prompt) {
  const message = String(prompt || '').trim()
  if (!message) return { ok: false, error: 'empty prompt' }
  if (workspaceAgentProcess) return { ok: false, error: 'agent already running' }

  return ensureOpenClawReady('workspace-agent').then((recovery) => {
    if (!recovery.ok) {
      return { ok: false, error: recovery.error || 'openclaw recovery failed' }
    }

    workspaceAgentProcess = { running: true }
    sendWorkspaceAgentOutput('> openclaw agent --local --json --agent main --thinking minimal --timeout 90 --message <prompt>\n', 'system')

    const escapedMessage = toPowerShellSingleQuoted(message)
    const command = [
      `$msg = ${escapedMessage}`,
      'openclaw agent --local --json --agent main --thinking minimal --timeout 90 --message $msg',
    ].join('; ')

    ;(async () => {
      const result = await runPowerShellAndReadStdout(command, 130000)
      const stdoutText = result.stdout || ''
      const stderrText = result.stderr || ''

      if (stdoutText.trim()) sendWorkspaceAgentOutput(stdoutText, 'stdout')
      if (stderrText.trim()) sendWorkspaceAgentOutput(stderrText, 'stderr')

      const parsedStdout = tryParseJsonFromText(stdoutText)
      const parsedStderr = tryParseJsonFromText(stderrText)

      let reply = firstNonEmptyText([
        extractReplyTextFromParsed(parsedStdout),
        extractReplyTextFromParsed(parsedStderr),
      ])

      if (!reply) {
        const plainStdout = stripAnsi(stdoutText).trim()
        const plainStderr = stripAnsi(stderrText).trim()
        reply = firstNonEmptyText([plainStdout, plainStderr])
      }

      safeSend('workspace-agent-finished', {
        ok: result.ok,
        code: result.ok ? 0 : -1,
        reply,
        stderr: stderrText,
        error: result.ok ? '' : (result.error || ''),
      })

      workspaceAgentProcess = null
    })()

    return { ok: true, started: true }
  })
}

function toPowerShellSingleQuoted(value) {
  return `'${String(value || '').replace(/'/g, "''")}'`
}

function runPowerShellShellCommand(shellCommand) {
  const pwsh = resolvePowerShellBinary()
  return new Promise((resolve) => {
    execFile(
      pwsh,
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', shellCommand],
      { windowsHide: true, env: buildOpenClawEnv() },
      (error) => {
        if (error) {
          resolve({ ok: false, error: error.message })
          return
        }
        resolve({ ok: true })
      },
    )
  })
}

function openAdminPowerShellWindow() {
  return runPowerShellShellCommand("Start-Process powershell -Verb RunAs -ArgumentList '-NoExit'")
}

function runAdminPowerShellCommand(command) {
  const safeCommand = String(command || '').trim()
  if (!safeCommand) return openAdminPowerShellWindow()

  const shellCommand = `Start-Process powershell -Verb RunAs -ArgumentList '-NoExit','-Command',${toPowerShellSingleQuoted(safeCommand)}`
  return runPowerShellShellCommand(shellCommand)
}

function runPowerShellAndReadStdout(command, timeoutMs = 10000) {
  const pwsh = resolvePowerShellBinary()
  return new Promise((resolve) => {
    execFile(
      pwsh,
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command],
      { windowsHide: true, timeout: timeoutMs, env: buildOpenClawEnv() },
      (error, stdout, stderr) => {
        if (error) {
          resolve({ ok: false, stdout: stdout || '', stderr: stderr || '', error: error.message })
          return
        }
        resolve({ ok: true, stdout: stdout || '', stderr: stderr || '' })
      },
    )
  })
}

async function isProcessElevated() {
  const command = "([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)"
  const result = await runPowerShellAndReadStdout(command)
  const output = `${result.stdout || ''}${result.stderr || ''}`.trim().toLowerCase()
  return output.includes('true')
}

function getRelaunchArgs() {
  const args = process.argv.slice(1)
  return args.map(arg => `'${String(arg).replace(/'/g, "''")}'`).join(',')
}

async function relaunchAppAsAdmin() {
  const exePath = process.execPath.replace(/'/g, "''")
  const argList = getRelaunchArgs()
  const shellCommand = argList
    ? `Start-Process -FilePath '${exePath}' -Verb RunAs -ArgumentList ${argList}`
    : `Start-Process -FilePath '${exePath}' -Verb RunAs`

  const result = await runPowerShellShellCommand(shellCommand)
  if (result.ok) {
    app.exit(0)
    return { ok: true }
  }

  return { ok: false, error: result.error || 'failed to relaunch as admin' }
}

function stopOpenClawTerminalSession() {
  if (!openClawTerminalSession) return

  try {
    openClawTerminalSession.proc.stdin.write('exit\r\n')
  } catch {}

  try {
    openClawTerminalSession.proc.kill()
  } catch {}

  openClawTerminalSession = null
}

function startOpenClawTerminalSession() {
  if (openClawTerminalSession?.proc && !openClawTerminalSession.proc.killed) {
    return { ok: true, started: false }
  }

  const pwsh = resolvePowerShellBinary()
  const proc = spawn(pwsh, ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass'], {
    cwd: process.cwd(),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: buildOpenClawEnv(),
  })

  openClawTerminalSession = { proc }

  proc.stdout.on('data', (buf) => {
    const text = buf.toString('utf8').replace(/\r/g, '')
    inspectTerminalProbeOutput(text)
    sendOpenClawOutput(text, 'stdout')
  })

  proc.stderr.on('data', (buf) => {
    const text = buf.toString('utf8').replace(/\r/g, '')
    inspectTerminalProbeOutput(text)
    sendOpenClawOutput(text, 'stderr')
  })

  proc.on('error', (error) => {
    sendOpenClawOutput(`[terminal] ${error.message} (pwsh=${pwsh})\n`, 'stderr')
    openClawTerminalSession = null
  })

  proc.on('close', (code) => {
    sendOpenClawOutput(`[terminal] session closed (code=${code ?? 0})\n`, 'system')
    openClawTerminalSession = null
  })

  sendOpenClawOutput(`[terminal] embedded PowerShell session started (pwsh=${pwsh})\n`, 'system')
  return { ok: true, started: true }
}

function sendOpenClawTerminalInput(input) {
  const text = String(input || '')
  if (!text.trim()) return { ok: false, error: 'empty input' }
  if (!openClawTerminalSession?.proc || openClawTerminalSession.proc.killed) {
    return { ok: false, error: 'terminal not started' }
  }

  if (/^\s*openclaw\s+gateway\s+probe\b/i.test(text)) {
    openClawTerminalProbeArmed = true
    openClawTerminalProbeOutput = ''
  }

  openClawTerminalSession.proc.stdin.write(`${text}\r\n`)
  return { ok: true }
}

function runOpenClawCommandWithStreaming(commandId) {
  const item = openClawCommands.find(cmd => cmd.id === commandId)
  if (!item) return { ok: false, error: 'unknown command id' }
  if (openClawProcess) return { ok: false, error: 'command already running' }

  const runId = Date.now()
  const tempDir = app.getPath('temp')
  const logPath = path.join(tempDir, `openclaw-install-${runId}.log`)
  const statusPath = path.join(tempDir, `openclaw-install-${runId}.status`)
  const scriptPath = path.join(tempDir, `openclaw-install-${runId}.ps1`)

  const escapedLogPath = logPath.replace(/'/g, "''")
  const escapedStatusPath = statusPath.replace(/'/g, "''")
  const escapedCommand = item.command.replace(/'/g, "''")

  const elevatedScript = [
    "$ErrorActionPreference = 'Continue'",
    "$ProgressPreference = 'SilentlyContinue'",
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    `$logPath = '${escapedLogPath}'`,
    `$statusPath = '${escapedStatusPath}'`,
    'function Write-InstallLog([string]$line) {',
    '  if ($null -eq $line) { return }',
    '  [System.IO.File]::AppendAllText($logPath, $line + [Environment]::NewLine, [System.Text.Encoding]::UTF8)',
    '}',
    "$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)",
    'Write-InstallLog "[openclaw] admin mode: $admin"',
    "$command = @'",
    escapedCommand,
    "'@",
    'try {',
    '  Invoke-Expression $command 2>&1 | ForEach-Object { Write-InstallLog $_.ToString() }',
    '  $code = if ($LASTEXITCODE -is [int]) { $LASTEXITCODE } else { 0 }',
    '} catch {',
    '  Write-InstallLog $_.ToString()',
    '  $code = 1',
    '}',
    'Set-Content -Path $statusPath -Value $code -Encoding UTF8',
    'exit $code',
    '',
  ].join('\r\n')

  fs.writeFileSync(logPath, '', 'utf8')
  fs.writeFileSync(scriptPath, elevatedScript, 'utf8')

  openClawProcess = {
    logPath,
    statusPath,
    scriptPath,
    offset: 0,
    pollTimer: null,
  }

  sendOpenClawOutput(`> ${item.command}\n`, 'system')
  sendOpenClawOutput('[openclaw] waiting for UAC confirmation...\n', 'system')

  const launchCommand = `Start-Process powershell -Verb RunAs -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File',${toPowerShellSingleQuoted(scriptPath)}`

  openClawProcess.pollTimer = setInterval(() => {
    if (!openClawProcess) return

    try {
      if (fs.existsSync(logPath)) {
        const content = fs.readFileSync(logPath, 'utf8')
        if (content.length > openClawProcess.offset) {
          const delta = content.slice(openClawProcess.offset)
          openClawProcess.offset = content.length
          sendOpenClawOutput(delta, 'stdout')
        }
      }

      if (fs.existsSync(statusPath)) {
        const codeText = fs.readFileSync(statusPath, 'utf8').trim()
        const code = Number.isNaN(Number(codeText)) ? 1 : Number(codeText)
        const ok = code === 0
        safeSend('openclaw-command-finished', {
          ok,
          code,
          commandId,
        })

        clearInterval(openClawProcess.pollTimer)
        openClawProcess = null

        try {
          fs.unlinkSync(statusPath)
        } catch {}
        try {
          fs.unlinkSync(scriptPath)
        } catch {}
      }
    } catch (error) {
      sendOpenClawOutput(`${error.message}\n`, 'stderr')
    }
  }, 600)

  const pwsh = resolvePowerShellBinary()

  execFile(
    pwsh,
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', launchCommand],
    { windowsHide: true, env: buildOpenClawEnv() },
    (error) => {
      if (!error) return

      if (openClawProcess?.pollTimer) {
        clearInterval(openClawProcess.pollTimer)
      }
      openClawProcess = null
      sendOpenClawOutput(`${error.message}\n`, 'stderr')
      safeSend('openclaw-command-finished', {
        ok: false,
        code: -1,
        commandId,
        error: error.message,
      })

      try {
        fs.unlinkSync(statusPath)
      } catch {}
      try {
        fs.unlinkSync(scriptPath)
      } catch {}
    },
  )

  return { ok: true, started: true }
}

function applyDraftRoot(rawDraftRoot) {
  const draftRoot = (rawDraftRoot || '').trim()
  if (draftRoot && !fs.existsSync(draftRoot)) {
    return { ok: false, error: 'draft root path does not exist' }
  }

  settings.draftRoot = draftRoot

  const draftsResult = listDrafts()
  const stillExists = draftsResult.drafts.some(item => item.path === settings.selectedDraftPath)
  if (!stillExists) settings.selectedDraftPath = ''

  saveSettings(settings)
  safeSend('draft-root-changed', settings.draftRoot)
  safeSend('selected-draft-changed', settings.selectedDraftPath)

  return { ok: true, draftRoot: settings.draftRoot, resolvedDraftRoot: resolveDraftRoot() }
}

function loadSettings() {
  try {
    return withDefaults(JSON.parse(fs.readFileSync(settingsPath, 'utf-8')))
  } catch {
    return withDefaults()
  }
}

function saveSettings(settings) {
  fs.writeFileSync(settingsPath, JSON.stringify(withDefaults(settings), null, 2), 'utf-8')
}

let win
let settings = loadSettings()

function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 980,
    minWidth: 1360,
    minHeight: 860,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
    },
  })

  win.loadFile(path.join(__dirname, '../renderer/index.html'))
  win.webContents.on('did-finish-load', () => {
    safeSend('openclaw-runtime-status', openClawRuntimeStatus)
  })

  win.on('closed', () => {
    win = null
  })
}

function applyLang(lang) {
  settings.lang = lang
  saveSettings(settings)
  buildMenu(lang, win, applyLang)
  // 通知渲染进程同步语言
  safeSend('lang-changed', lang)
}

app.whenReady().then(() => {
  createWindow()
  buildMenu(settings.lang, win, applyLang)

  // 渲染进程请求当前语言
  ipcMain.handle('get-lang', () => settings.lang)

  // 渲染进程切换语言（页面内按钮触发）
  ipcMain.on('set-lang', (_, lang) => applyLang(lang))

  ipcMain.handle('list-drafts', () => listDrafts())

  ipcMain.handle('get-draft-root', () => ({
    draftRoot: settings.draftRoot,
    resolvedDraftRoot: resolveDraftRoot(),
  }))

  ipcMain.handle('set-draft-root', (_, draftRoot) => applyDraftRoot(draftRoot))

  ipcMain.handle('pick-draft-root', async () => {
    if (!win) return { canceled: true }

    const result = await dialog.showOpenDialog(win, {
      title: '选择剪映草稿根目录',
      properties: ['openDirectory'],
    })

    if (result.canceled || !result.filePaths.length) return { canceled: true }
    return { canceled: false, draftRoot: result.filePaths[0] }
  })

  ipcMain.handle('get-selected-draft', () => settings.selectedDraftPath)

  ipcMain.handle('get-openclaw-commands', () => openClawCommands)

  ipcMain.handle('open-admin-powershell', async () => openAdminPowerShellWindow())

  ipcMain.handle('is-process-elevated', async () => ({ ok: true, elevated: await isProcessElevated() }))

  ipcMain.handle('relaunch-as-admin', async () => relaunchAppAsAdmin())

  ipcMain.handle('start-openclaw-terminal', async () => startOpenClawTerminalSession())

  ipcMain.handle('send-openclaw-terminal-input', async (_, input) => sendOpenClawTerminalInput(input))

  ipcMain.handle('stop-openclaw-terminal', async () => {
    stopOpenClawTerminalSession()
    return { ok: true }
  })

  ipcMain.handle('run-openclaw-command', async (_, commandId) => {
    return runOpenClawCommandWithStreaming(commandId)
  })

  ipcMain.handle('get-openclaw-runtime-status', () => openClawRuntimeStatus)

  ipcMain.handle('recover-openclaw', async () => ensureOpenClawReady('manual'))

  ipcMain.handle('run-workspace-agent', async (_, prompt) => runWorkspaceAgent(prompt))

  ipcMain.handle('select-draft', (_, draftPath) => {
    if (typeof draftPath !== 'string' || draftPath.trim() === '') {
      settings.selectedDraftPath = ''
      saveSettings(settings)
      safeSend('selected-draft-changed', '')
      return { ok: true, selectedDraftPath: '' }
    }

    const draftFile = path.join(draftPath, 'draft_content.json')
    if (!fs.existsSync(draftFile)) {
      return { ok: false, error: 'draft_content.json not found' }
    }

    settings.selectedDraftPath = draftPath
    saveSettings(settings)
    safeSend('selected-draft-changed', draftPath)
    return { ok: true, selectedDraftPath: draftPath }
  })
})

app.whenReady().then(() => {
  setTimeout(() => {
    ensureOpenClawReady('startup').catch(() => {})
    scheduleOpenClawAutoRetry()
  }, 1200)
})

app.on('window-all-closed', () => {
  if (openClawRetryTimer) {
    clearInterval(openClawRetryTimer)
    openClawRetryTimer = null
  }

  if (openClawProcess?.pollTimer) {
    clearInterval(openClawProcess.pollTimer)
  }

  stopOpenClawTerminalSession()
  if (process.platform !== 'darwin') app.quit()
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
})
