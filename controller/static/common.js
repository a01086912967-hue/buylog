// 공통: API 호출, 부드러운 버튼 상태, 알림
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const won = (n) => (n ? Number(n).toLocaleString('ko-KR') + '원' : '가격 미정');
const date = (t) => { const d = new Date(t * 1000); return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`; };

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  let data = null;
  try { data = await res.json(); } catch (e) {}
  if (!res.ok) {
    const err = new Error((data && data.detail) || '문제가 생겼어요. 다시 해 주세요');
    err.status = res.status;
    throw err;
  }
  return data;
}

// 버튼을 누르면: 처리 중(빙글) → ✓ 완료 문구 → 원래대로 천천히 돌아옴
async function act(btn, fn, doneText = '완료했어요', { keepDone = 1600 } = {}) {
  if (btn.dataset.busy) return;
  btn.dataset.busy = '1';
  const orig = btn.innerHTML;
  btn.classList.add('busy');
  btn.innerHTML = '<span class="spin"></span>처리하는 중';
  try {
    const out = await fn();
    btn.classList.remove('busy');
    btn.classList.add('done');
    btn.innerHTML = `<span class="ck">✓</span>${esc(doneText)}`;
    await wait(keepDone);
    return out;
  } catch (e) {
    btn.classList.remove('busy');
    btn.classList.add('err');
    btn.innerHTML = esc(e.message);
    await wait(1900);
    throw e;
  } finally {
    btn.classList.remove('busy', 'done', 'err');
    btn.innerHTML = orig;
    delete btn.dataset.busy;
  }
}

function toast(text) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = text;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2500);
}

async function copy(text, btn) {
  try { await navigator.clipboard.writeText(text); } catch (e) {}
  const o = btn.textContent;
  btn.textContent = '복사했어요';
  btn.classList.add('done');
  await wait(1300);
  btn.textContent = o;
  btn.classList.remove('done');
}
