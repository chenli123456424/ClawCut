const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('electronAPI', {
  getLang: () => ipcRenderer.invoke('get-lang'),
  setLang: (lang) => ipcRenderer.send('set-lang', lang),
  onLangChanged: (callback) => ipcRenderer.on('lang-changed', (_, lang) => callback(lang)),
})
