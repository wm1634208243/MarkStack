function markMarkStack() {
  if (!document.querySelector('meta[name="markstack-app"]')) return false;
  document.documentElement.dataset.markstackExtension = '1';
  document.dispatchEvent(new Event('markstack-extension'));
  return true;
}

if (!markMarkStack()) {
  const observer = new MutationObserver(() => {
    if (markMarkStack()) observer.disconnect();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
}
