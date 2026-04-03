const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('path')
const fs = require('fs')
const { buildMenu } = require('./menu')

// 持久化语言设置到本地文件
const settingsPath = path.join(app.getPath('userData'), 'settings.json')

function loadSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsPath, 'utf-8'))
  } catch {
    return { lang: 'zh' }
  }
}

function saveSettings(settings) {
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf-8')
}

let win
let settings = loadSettings()

function createWindow() {
  win = new BrowserWindow({
    width: 900,
    height: 650,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
    },
  })

  win.loadFile(path.join(__dirname, '../renderer/index.html'))
}

function applyLang(lang) {
  settings.lang = lang
  saveSettings(settings)
  buildMenu(lang, win, applyLang)
  // 通知渲染进程同步语言
  if (win) win.webContents.send('lang-changed', lang)
}

app.whenReady().then(() => {
  createWindow()
  buildMenu(settings.lang, win, applyLang)

  // 渲染进程请求当前语言
  ipcMain.handle('get-lang', () => settings.lang)

  // 渲染进程切换语言（页面内按钮触发）
  ipcMain.on('set-lang', (_, lang) => applyLang(lang))
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
})
