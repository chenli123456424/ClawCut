const translations = {
  zh: {
    title: '✂ ClawCut',
    placeholder: '输入剪辑指令，例如：把第3段和第7段拼接，加上字幕…',
    startBtn: '开始生成',
    emptyAlert: '请输入剪辑指令',
    langToggle: 'EN',
  },
  en: {
    title: '✂ ClawCut',
    placeholder: 'Enter editing instructions, e.g. merge clip 3 and 7, add subtitles…',
    startBtn: 'Generate',
    emptyAlert: 'Please enter editing instructions',
    langToggle: '中文',
  },
}

let currentLang = 'zh'

function t(key) {
  return translations[currentLang][key] ?? key
}

function applyTranslations() {
  document.documentElement.lang = currentLang === 'zh' ? 'zh-CN' : 'en'
  document.querySelectorAll('[data-i18n]').forEach(el => {
    const key = el.dataset.i18n
    if (el.tagName === 'TEXTAREA') {
      el.placeholder = t(key)
    } else {
      el.textContent = t(key)
    }
  })
}

function setLang(lang) {
  currentLang = lang
  applyTranslations()
  // 同步到主进程（菜单 radio 状态 + 持久化）
  if (window.electronAPI) window.electronAPI.setLang(lang)
}

function toggleLang() {
  setLang(currentLang === 'zh' ? 'en' : 'zh')
}

document.addEventListener('DOMContentLoaded', async () => {
  // 从主进程读取持久化的语言设置
  if (window.electronAPI) {
    currentLang = await window.electronAPI.getLang()
    // 监听菜单切换语言
    window.electronAPI.onLangChanged(lang => {
      currentLang = lang
      applyTranslations()
    })
  }
  applyTranslations()
})
