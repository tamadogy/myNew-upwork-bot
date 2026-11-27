(function () {
  const err = new URLSearchParams(location.search).get('error');
  if (!err) return;
  const el = document.getElementById('loginError');
  el.textContent = err === 'locked' ? 'Too many failed attempts. Try again in 15 minutes.' : 'Wrong username or password.';
  el.hidden = false;
})();
