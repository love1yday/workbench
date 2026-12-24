;(function () {
  try {
    var saved = localStorage.getItem('workbench_theme')
    var prefersDark =
      window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
    var theme = saved === 'dark' || saved === 'light' ? saved : prefersDark ? 'dark' : 'light'
    if (theme === 'dark') document.documentElement.classList.add('dark')
  } catch {
    // Ignore storage or matchMedia access errors in restricted environments
  }
})()
