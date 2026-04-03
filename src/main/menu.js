const { Menu, app } = require('electron')

const menuTranslations = {
  zh: {
    file: '文件',
    newProject: '新建项目',
    openProject: '打开项目',
    save: '保存',
    quit: '退出',
    edit: '编辑',
    undo: '撤销',
    redo: '重做',
    cut: '剪切',
    copy: '复制',
    paste: '粘贴',
    view: '视图',
    reload: '重新加载',
    toggleDevTools: '开发者工具',
    settings: '设置',
    language: '语言',
    langZh: '中文',
    langEn: 'English',
    help: '帮助',
    about: '关于 ClawCut',
  },
  en: {
    file: 'File',
    newProject: 'New Project',
    openProject: 'Open Project',
    save: 'Save',
    quit: 'Quit',
    edit: 'Edit',
    undo: 'Undo',
    redo: 'Redo',
    cut: 'Cut',
    copy: 'Copy',
    paste: 'Paste',
    view: 'View',
    reload: 'Reload',
    toggleDevTools: 'Toggle DevTools',
    settings: 'Settings',
    language: 'Language',
    langZh: '中文',
    langEn: 'English',
    help: 'Help',
    about: 'About ClawCut',
  },
}

function buildMenu(lang, win, onLangChange) {
  const T = menuTranslations[lang]

  const template = [
    {
      label: T.file,
      submenu: [
        { label: T.newProject, accelerator: 'CmdOrCtrl+N', click: () => {} },
        { label: T.openProject, accelerator: 'CmdOrCtrl+O', click: () => {} },
        { label: T.save, accelerator: 'CmdOrCtrl+S', click: () => {} },
        { type: 'separator' },
        { label: T.quit, accelerator: 'CmdOrCtrl+Q', role: 'quit' },
      ],
    },
    {
      label: T.edit,
      submenu: [
        { label: T.undo, role: 'undo' },
        { label: T.redo, role: 'redo' },
        { type: 'separator' },
        { label: T.cut, role: 'cut' },
        { label: T.copy, role: 'copy' },
        { label: T.paste, role: 'paste' },
      ],
    },
    {
      label: T.view,
      submenu: [
        { label: T.reload, role: 'reload' },
        { label: T.toggleDevTools, role: 'toggleDevTools' },
      ],
    },
    {
      label: T.settings,
      submenu: [
        {
          label: T.language,
          submenu: [
            {
              label: T.langZh,
              type: 'radio',
              checked: lang === 'zh',
              click: () => onLangChange('zh'),
            },
            {
              label: T.langEn,
              type: 'radio',
              checked: lang === 'en',
              click: () => onLangChange('en'),
            },
          ],
        },
      ],
    },
    {
      label: T.help,
      submenu: [{ label: T.about, click: () => {} }],
    },
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

module.exports = { buildMenu }
