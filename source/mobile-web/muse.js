'use strict';

/** Presentation only: every action delegates to the existing session UI. */
(function chatNpdMobilePresentation() {
  const root = document.documentElement;
  const app = document.getElementById('app');
  const chat = document.getElementById('chat');
  const style = document.getElementById('npd-muse-style');
  if (!app || !chat || !style || document.getElementById('npd-dock')) return;
  root.classList.add('npd-muse');

  const icons = {
    chats: '<path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H8l-4 2v-5.5A7.5 7.5 0 1 1 20 11.5Z"/>',
    activity: '<path d="M4 5h16v15H4zM8 3v4M16 3v4M8 11h8M8 15h5"/>',
    files: '<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h6"/>',
    approvals: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="m8 12 3 3 5-6"/>',
    settings: '<path d="M4 7h6m4 0h6M4 17h10m4 0h2"/><circle cx="12" cy="7" r="2"/><circle cx="16" cy="17" r="2"/>',
    menu: '<path d="M5 7h14M5 12h14M5 17h14"/>',
    send: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  };
  function svg(name) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + icons[name] + '</svg>';
  }
  const english = () => root.lang === 'en';
  const wording = {
    chats: ['会话', 'Chats'], activity: ['动态', 'Activity'], files: ['文件', 'Files'],
    approvals: ['审批', 'Approvals'], settings: ['设置', 'Settings'],
  };
  function setRootClass(name, value) {
    if (root.classList.contains(name) !== value) root.classList.toggle(name, value);
  }
  const header = document.querySelector('.phone-header');
  const wordmark = header?.querySelector('.wordmark');
  if (wordmark) {
    wordmark.classList.add('npd-brand');
    wordmark.replaceChildren();
    const mark = document.createElement('img');
    mark.src = '/chatnpd-mark.png'; mark.alt = ''; mark.width = 64; mark.height = 64;
    const name = document.createElement('span'); name.textContent = 'ChatNPD';
    wordmark.append(mark, name);
  }
  const welcomeMark = document.querySelector('#welcome img');
  if (welcomeMark) welcomeMark.src = '/chatnpd-mark.png';
  const loginHeading = document.querySelector('[data-i18n="连接你的 Codex"]');
  if (loginHeading) loginHeading.removeAttribute('data-i18n');
  document.querySelector('title')?.removeAttribute('data-i18n');

  const menu = document.createElement('button');
  menu.type = 'button'; menu.className = 'npd-menu'; menu.innerHTML = svg('menu'); menu.hidden = true;
  header?.append(menu);
  const settings = header?.querySelector('[data-open-appearance]');
  if (settings) settings.innerHTML = svg('settings');
  const send = document.getElementById('send');
  if (send) {
    send.querySelector('span')?.classList.add('npd-send-label');
    send.insertAdjacentHTML('afterbegin', svg('send'));
  }

  const dock = document.createElement('nav');
  dock.id = 'npd-dock'; dock.className = 'npd-dock'; dock.hidden = true;
  const buttons = {};
  for (const key of Object.keys(wording)) {
    const button = document.createElement('button');
    button.type = 'button'; button.dataset.npdNav = key; button.innerHTML = svg(key) + '<span></span>';
    button.onclick = () => navigate(key); buttons[key] = button; dock.append(button);
  }
  const count = document.createElement('b'); count.className = 'npd-count'; count.hidden = true;
  buttons.approvals.append(count);
  document.body.append(dock);
  let selected = 'chats';
  let selectedChat = null;
  let frame = null;
  function schedule() {
    if (frame !== null) return;
    frame = requestAnimationFrame(() => { frame = null; sync(); });
  }
  function readableChat() {
    return !app.hidden && app.classList.contains('chat-open') && !chat.hidden;
  }
  function returnToTimeline() {
    const tab = chat.querySelector('.wb-tab[data-tab="chat"] > button');
    if (tab) tab.click();
  }
  function focusTimeline(target) {
    returnToTimeline();
    const node = target || document.getElementById('timeline');
    if (!node || node.hidden) return;
    node.scrollIntoView({block: 'nearest', behavior: 'auto'});
    if (!node.matches('button,input,textarea,select,[tabindex]')) node.tabIndex = -1;
    node.focus({preventScroll: true});
  }
  function navigate(key) {
    if (app.hidden || buttons[key]?.disabled) return;
    selected = key;
    if (key === 'chats') {
      if (readableChat()) document.getElementById('back')?.click();
      else document.getElementById('search')?.focus({preventScroll: true});
    } else if (key === 'settings') {
      const opener = header?.querySelector('[data-open-appearance]');
      opener?.click();
    } else if (key === 'files') {
      if (!readableChat()) return;
      // This is the same local project-file action already offered by Workbench.
      if (window.BridgeWorkbench?.current) window.BridgeWorkbench.files();
      else chat.querySelector('.wb-add')?.click();
    } else if (key === 'approvals') {
      if (!readableChat()) return;
      const request = document.querySelector('#approvals .approval:not([hidden])');
      focusTimeline(request || document.getElementById('approvals'));
      if (!request) announce(english() ? 'No pending approvals in this chat.' : '这条会话当前没有待审批请求。');
    } else if (key === 'activity') {
      if (!readableChat()) return;
      // Activity is the selected conversation's actual timeline, never a fabricated feed.
      const activity = Array.from(chat.querySelectorAll('#messages .activity:not([hidden])')).at(-1);
      focusTimeline(activity || document.getElementById('working')?.hidden === false && document.getElementById('working') || document.getElementById('timeline'));
    }
    schedule();
  }
  menu.onclick = () => navigate('chats');
  function announce(text) {
    const toast = document.getElementById('toast');
    if (!toast) return;
    toast.textContent = text; toast.hidden = false;
    clearTimeout(announce.timer);
    announce.timer = setTimeout(() => { if (toast.textContent === text) toast.hidden = true; }, 3000);
  }
  function relabel() {
    dock.setAttribute('aria-label', english() ? 'Conversation navigation' : '会话导航');
    menu.setAttribute('aria-label', english() ? 'Open chats' : '打开会话列表');
    for (const [key, button] of Object.entries(buttons)) {
      const label = wording[key][english() ? 1 : 0];
      if (button.querySelector('span').textContent !== label) button.querySelector('span').textContent = label;
      button.setAttribute('aria-label', label);
    }
    if (loginHeading) loginHeading.textContent = english() ? 'Connect to ChatNPD' : '连接你的 ChatNPD';
    const title = english() ? 'ChatNPD · Mobile' : 'ChatNPD · 手机连接';
    if (document.title !== title) document.title = title;
  }
  function sync() {
    const authenticated = !app.hidden;
    const open = readableChat();
    const id = typeof currentId === 'string' ? currentId : null;
    if (id !== selectedChat) { selectedChat = id; selected = 'chats'; }
    if (dock.hidden !== !authenticated) dock.hidden = !authenticated;
    if (menu.hidden !== !authenticated) menu.hidden = !authenticated;
    setRootClass('npd-chat-visible', open);
    setRootClass('npd-files-visible', open && chat.classList.contains('workbench-active'));
    for (const key of ['activity', 'files', 'approvals']) buttons[key].disabled = !open;
    const pending = document.querySelectorAll('#approvals .approval:not([hidden])').length;
    count.hidden = !pending;
    if (count.textContent !== String(Math.min(99, pending))) count.textContent = String(Math.min(99, pending));
    const settingsOpen = document.getElementById('appearance-dialog')?.open === true;
    const current = settingsOpen ? 'settings' : !open ? 'chats' : chat.classList.contains('workbench-active') ? 'files' : ['activity', 'approvals'].includes(selected) ? selected : 'chats';
    for (const [key, button] of Object.entries(buttons)) {
      if (key === current) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    relabel();
    keyboard();
  }
  function keyboard() {
    const active = document.activeElement;
    const textEntry = active?.matches('input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="color"]),textarea,[contenteditable="true"]');
    const viewport = window.visualViewport;
    const compressed = viewport && window.innerHeight - viewport.height - viewport.offsetTop > 120;
    setRootClass('npd-keyboard', !!textEntry && !!compressed);
  }
  // Bootstrap appends optional style nodes later. The presentation remains last.
  new MutationObserver(() => {
    const styles = Array.from(document.head.querySelectorAll('link[rel="stylesheet"],style'));
    if (styles.at(-1) !== style) document.head.append(style);
  }).observe(document.head, {childList: true});
  new MutationObserver(schedule).observe(app, {childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class']});
  new MutationObserver(schedule).observe(root, {attributes: true, attributeFilter: ['lang', 'data-theme']});
  const appearance = document.getElementById('appearance-dialog');
  if (appearance) new MutationObserver(schedule).observe(appearance, {attributes: true, attributeFilter: ['open']});
  for (const event of ['bridge-authenticated', 'bridge-auth-lost', 'bridge-logged-out']) document.addEventListener(event, schedule);
  document.addEventListener('focusin', keyboard);
  document.addEventListener('focusout', keyboard);
  window.visualViewport?.addEventListener('resize', keyboard);
  window.visualViewport?.addEventListener('scroll', keyboard);
  document.querySelectorAll('[data-open-appearance]').forEach(button => button.addEventListener('click', () => { selected = 'settings'; }));
  sync();
})();
