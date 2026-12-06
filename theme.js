(function() {
  const saved = localStorage.getItem('sky_theme');
  const theme = saved === 'darker' ? 'darker' : 'dark';
  document.documentElement.setAttribute('data-theme', theme);
})();
