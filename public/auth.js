// Sign in / create account.

const params = new URLSearchParams(location.search);
const nextParam = params.get('next');
const nextUrl = nextParam && nextParam.startsWith('/') && !nextParam.startsWith('//') ? nextParam : '/lobby';

function setMsg(el, text, kind) {
  if (!el) return;
  el.textContent = text;
  el.className = `form-msg show ${kind}`;
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  });
  let data = {};
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again.');
  return data;
}

document.getElementById('signin-form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const msg = document.getElementById('signin-msg');
  const button = form.querySelector('button[type="submit"]');
  const body = {
    identifier: form.identifier.value.trim(),
    password: form.password.value,
    remember: form.remember.checked,
  };
  if (!body.identifier || !body.password) {
    setMsg(msg, 'Enter your username or email and your password.', 'error');
    return;
  }
  button.disabled = true;
  try {
    await postJson('/api/auth/signin', body);
    setMsg(msg, 'Signed in. Opening the lobby…', 'ok');
    location.href = nextUrl;
  } catch (err) {
    setMsg(msg, err.message, 'error');
    button.disabled = false;
  }
});

document.getElementById('signup-form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const msg = document.getElementById('signup-msg');
  const button = form.querySelector('button[type="submit"]');
  const body = {
    username: form.username.value.trim(),
    email: form.email.value.trim(),
    password: form.password.value,
    remember: form.remember.checked,
  };
  if (!body.username || !body.email || !body.password) {
    setMsg(msg, 'Fill in a username, an email and a password.', 'error');
    return;
  }
  button.disabled = true;
  try {
    await postJson('/api/auth/signup', body);
    setMsg(msg, 'Account created. Opening the lobby…', 'ok');
    location.href = nextUrl;
  } catch (err) {
    setMsg(msg, err.message, 'error');
    button.disabled = false;
  }
});

// If a session already exists, say so instead of silently failing a new login.
fetch('/api/auth/me', { credentials: 'same-origin' })
  .then((r) => (r.ok ? r.json() : null))
  .then((data) => {
    if (!data || !data.user) return;
    const msg = document.getElementById('signin-msg');
    if (!msg || msg.classList.contains('show')) return;
    msg.className = 'form-msg show ok';
    msg.textContent = `You are signed in as ${data.user.username}. `;
    const link = document.createElement('a');
    link.href = '/lobby';
    link.textContent = 'Go to the lobby →';
    msg.appendChild(link);
  })
  .catch(() => {});
