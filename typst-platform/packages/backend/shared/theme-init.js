try {
  const s = JSON.parse(localStorage.getItem('global-settings') || 'null');
  document.documentElement.setAttribute('data-theme', s?.theme || 'light');
} catch {
  document.documentElement.setAttribute('data-theme', 'light');
}
