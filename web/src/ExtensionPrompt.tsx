import { useEffect, useState } from 'react';

const DISMISS_KEY = 'markstack.extensionPromptDismissed';

function extensionInstalled() {
  return document.documentElement.dataset.markstackExtension === '1';
}

export function ExtensionPrompt() {
  const [installed, setInstalled] = useState(extensionInstalled);
  const [dismissed, setDismissed] = useState(() => window.localStorage.getItem(DISMISS_KEY) === '1');

  useEffect(() => {
    const sync = () => {
      if (extensionInstalled()) setInstalled(true);
    };
    document.addEventListener('markstack-extension', sync);
    const timer = window.setTimeout(sync, 400);
    return () => {
      document.removeEventListener('markstack-extension', sync);
      window.clearTimeout(timer);
    };
  }, []);

  if (installed || dismissed) return null;

  return (
    <section className="install-banner" data-testid="extension-prompt">
      <div>
        <h2>安装浏览器扩展</h2>
        <p className="muted">扩展可以把当前页面只保存到 MarkStack，或同时写入浏览器书签。Chrome 和 Edge 不允许网页自行安装扩展，所以这一步会下载安装包。</p>
      </div>
      <ol>
        <li>点「下载扩展」，得到 markstack-extension.zip，然后解压。</li>
        <li>打开扩展页：Chrome 是 chrome://extensions，Edge 是 edge://extensions。</li>
        <li>打开「开发者模式」，再点「加载已解压的扩展程序」，选中解压后的文件夹。</li>
      </ol>
      <div className="row">
        <a className="primary" data-testid="extension-download" href="/api/extension/package">下载扩展</a>
        <button className="ghost" type="button" data-testid="extension-dismiss" onClick={() => {
          window.localStorage.setItem(DISMISS_KEY, '1');
          setDismissed(true);
        }}>以后再说</button>
      </div>
    </section>
  );
}
