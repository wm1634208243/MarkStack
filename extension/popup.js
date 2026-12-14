const server = document.querySelector('#server');
const username = document.querySelector('#username');
const password = document.querySelector('#password');
const status = document.querySelector('#status');

function show(text) {
  status.textContent = text;
}

function send(message) {
  return chrome.runtime.sendMessage(message);
}

function formatTime(value) {
  if (!value) return '尚未同步';
  return `上次同步 ${new Date(value).toLocaleString('zh-CN')}`;
}

async function refresh() {
  const data = await send({ type: 'status' });
  if (data?.serverUrl) server.value = data.serverUrl;
  if (data?.username) username.value = data.username;
  const lines = [data?.connected ? `已连接 ${data.username}` : '未连接', formatTime(data?.lastSyncAt)];
  if (data?.lastSyncError) lines.push(data.lastSyncError);
  show(lines.join('\n'));
  if (data?.connected) loadFolders().catch(() => undefined);
}

document.querySelector('#form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const origin = new URL(server.value.trim()).origin;
    const granted = await chrome.permissions.request({ origins: [`${origin}/*`] });
    if (!granted) {
      show('需要允许扩展访问这台 MarkStack 服务器');
      return;
    }
    const result = await send({
      type: 'login',
      serverUrl: server.value.trim(),
      username: username.value.trim(),
      password: password.value,
    });
    password.value = '';
    show(result?.ok ? '已登录，并完成一次同步' : (result?.message || '登录失败'));
    await refresh();
  } catch (error) {
    show(error.message || String(error));
  }
});

document.querySelector('#logout').addEventListener('click', async () => {
  await send({ type: 'logout' });
  show('已退出');
  await refresh();
});

document.querySelector('#sync').addEventListener('click', async () => {
  const result = await send({ type: 'sync' });
  show(result?.ok ? '同步完成' : (result?.message || '同步失败'));
  await refresh();
});

async function loadFolders() {
  const result = await send({ type: 'folders' });
  const select = document.querySelector('#folder');
  select.replaceChildren();
  if (!result?.ok) return;
  for (const folder of result.folders || []) {
    const option = document.createElement('option');
    option.value = folder.id;
    option.textContent = folder.special === 'toolbar' ? '书签栏' : folder.special === 'other' ? '其他书签' : folder.special === 'mobile' ? '移动书签' : folder.name;
    if (folder.special === 'toolbar') option.selected = true;
    select.append(option);
  }
}

document.querySelector('#save-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const browserSync = event.submitter?.id !== 'save-web';
  const result = await send({
    type: 'save',
    browserSync,
    folderId: document.querySelector('#folder').value,
    tags: document.querySelector('#tags').value,
    note: document.querySelector('#note').value,
    archive: document.querySelector('#archive').checked,
  });
  show(result?.message || (result?.ok ? '已保存' : '保存失败'));
  await refresh();
});

loadFolders();

refresh();
