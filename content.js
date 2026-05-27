(() => {
  'use strict';

  if (window.__BILI_CUSTOM_SPEED_TOOL__) return;
  window.__BILI_CUSTOM_SPEED_TOOL__ = true;

  const EXT_NAME = 'BiliBili Speed';
  const PRESET_SPEEDS = [3, 3.5, 4];
  const MAX_SPEED = 4.0;
  const MIN_SPEED = 0.25;
  const SPEED_RANGE_TEXT = '0.25 到 4.0';
  const STORAGE_KEYS = {
    speed: 'bsv_target_speed',
    speeds: 'bsv_added_speeds',
    pos: 'bsv_panel_position',
    collapsed: 'bsv_panel_collapsed'
  };

  const ACTIVE_NATIVE_CLASSES = [
    'active',
    'current',
    'selected',
    'on',
    'bpx-state-active',
    'bpx-player-ctrl-playbackrate-menu-item-active',
    'bilibili-player-active'
  ];

  const state = {
    panel: null,
    body: null,
    customInput: null,
    presetButtons: [],
    addedSpeeds: new Set(),
    lastSpeed: null,
    lastHref: location.href,
    refreshTimer: null,
    visible: false
  };

  function hasChromeStorage() {
    return typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
  }

  function readStorage(keys) {
    return new Promise((resolve) => {
      if (hasChromeStorage()) {
        chrome.storage.local.get(keys, (result) => resolve(result || {}));
        return;
      }

      const result = {};
      for (const key of keys) {
        const raw = localStorage.getItem(key);
        if (raw !== null) {
          try {
            result[key] = JSON.parse(raw);
          } catch {
            result[key] = raw;
          }
        }
      }
      resolve(result);
    });
  }

  function writeStorage(values) {
    if (hasChromeStorage()) {
      chrome.storage.local.set(values);
      return;
    }

    Object.entries(values).forEach(([key, value]) => {
      localStorage.setItem(key, JSON.stringify(value));
    });
  }

  function normalizeSpeed(value) {
    const speed = Number.parseFloat(String(value).trim());
    if (!Number.isFinite(speed)) return null;
    if (speed < MIN_SPEED || speed > MAX_SPEED) return null;
    return Number(speed.toFixed(2));
  }

  function sameSpeed(a, b) {
    return Math.abs(Number(a) - Number(b)) < 0.01;
  }

  function formatSpeed(value) {
    if (value === null || value === undefined || Number.isNaN(Number(value))) return '--';
    const rounded = Number(value);
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  }

  function formatNativeSpeed(value) {
    const speed = Number(value);
    if (!Number.isFinite(speed)) return '--x';
    if (Number.isInteger(speed)) return `${speed.toFixed(1)}x`;
    return `${speed.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}x`;
  }

  function parseSpeedFromText(text) {
    const match = String(text || '').match(/(\d+(?:\.\d+)?)\s*x/i);
    if (!match) return null;
    const speed = Number.parseFloat(match[1]);
    return Number.isFinite(speed) ? Number(speed.toFixed(2)) : null;
  }

  function isElementVisible(element) {
    if (!element || !element.isConnected) return false;
    const style = window.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = element.getBoundingClientRect();
    const area = Math.max(0, rect.width) * Math.max(0, rect.height);
    return area > 2000 && rect.bottom > 0 && rect.right > 0 && rect.top < window.innerHeight && rect.left < window.innerWidth;
  }

  function getVisibleVideo() {
    const videos = Array.from(document.querySelectorAll('video'));
    if (!videos.length) return null;

    const candidates = videos
      .map((video) => {
        const rect = video.getBoundingClientRect();
        const area = Math.max(0, rect.width) * Math.max(0, rect.height);
        const visible = isElementVisible(video);
        const playable = Boolean(video.currentSrc || video.src || video.readyState > 0 || Number.isFinite(video.duration));
        return { video, area, visible, playable, ready: video.readyState };
      })
      .filter((item) => item.visible || (item.playable && item.area > 2000));

    if (!candidates.length) return null;

    return candidates
      .sort((a, b) => Number(b.visible) - Number(a.visible) || Number(b.playable) - Number(a.playable) || b.area - a.area || b.ready - a.ready)[0].video;
  }

  function setPanelVisible(visible) {
    state.visible = visible;
    if (!state.panel) return;
    state.panel.classList.toggle('bsv-hidden', !visible);
  }

  function updateActivePreset() {
    state.presetButtons.forEach((button) => {
      const speed = Number(button.dataset.speed);
      button.classList.toggle('bsv-active', state.lastSpeed !== null && sameSpeed(speed, state.lastSpeed));
    });
  }

  function saveAddedSpeeds() {
    const speeds = Array.from(state.addedSpeeds)
      .map(Number)
      .filter((speed) => normalizeSpeed(speed) !== null)
      .sort((a, b) => b - a);

    writeStorage({
      [STORAGE_KEYS.speeds]: speeds,
      [STORAGE_KEYS.speed]: state.lastSpeed
    });
  }

  function getNativeSpeedMenus() {
    const selectors = [
      '.bpx-player-ctrl-playbackrate-menu',
      '.bilibili-player-video-btn-speed-menu',
      '.bilibili-player-video-speed-menu',
      '[class*="playbackrate"][class*="menu"]',
      '[class*="speed"][class*="menu"]'
    ];

    const menus = selectors.flatMap((selector) => Array.from(document.querySelectorAll(selector)));
    return Array.from(new Set(menus)).filter((menu) => {
      if (!menu || menu.closest('.bsv-panel')) return false;
      const classText = typeof menu.className === 'string' ? menu.className : '';
      if (/item/i.test(classText)) return false;
      const text = menu.textContent || '';
      return /\d+(?:\.\d+)?\s*x/i.test(text) || menu.querySelector('[data-value], [data-speed], [data-rate], li, button, div');
    });
  }

  function getNativeSpeedItems(menu) {
    const selectors = [
      '.bpx-player-ctrl-playbackrate-menu-item',
      '.bilibili-player-video-btn-speed-menu-list',
      '[class*="playbackrate"][class*="item"]',
      '[class*="speed"][class*="item"]',
      'li',
      'button',
      '[role="menuitem"]',
      '[data-value]',
      '[data-speed]',
      '[data-rate]'
    ];

    const raw = selectors.flatMap((selector) => Array.from(menu.querySelectorAll(selector)));
    const unique = Array.from(new Set(raw));
    const speedItems = unique.filter((item) => parseSpeedFromText(item.textContent) !== null || normalizeSpeed(item.dataset.value || item.dataset.speed || item.dataset.rate) !== null);

    if (speedItems.length) return speedItems;

    return Array.from(menu.children).filter((item) => parseSpeedFromText(item.textContent) !== null);
  }

  function getSpeedFromItem(item) {
    const fromData = normalizeSpeed(item.dataset.value || item.dataset.speed || item.dataset.rate || item.getAttribute('data-playback-rate'));
    if (fromData !== null) return fromData;
    const fromText = parseSpeedFromText(item.textContent);
    return fromText === null ? null : Number(fromText.toFixed(2));
  }

  function removeNativeSelectionFlags(root) {
    const targets = [root, ...Array.from(root.querySelectorAll('*'))];
    targets.forEach((element) => {
      if (!element.classList) return;
      element.classList.remove('bsv-native-selected');
      ACTIVE_NATIVE_CLASSES.forEach((className) => element.classList.remove(className));
      element.removeAttribute('aria-selected');
      element.removeAttribute('data-selected');
    });
  }

  function setNativeItemLabel(item, speed) {
    const label = formatNativeSpeed(speed);
    const textTargets = Array.from(item.querySelectorAll('*')).filter((node) => parseSpeedFromText(node.textContent) !== null);
    const target = textTargets.length ? textTargets[textTargets.length - 1] : item;

    target.textContent = label;
    item.setAttribute('title', label);
    item.setAttribute('aria-label', label);
    item.dataset.value = String(speed);
    item.dataset.speed = String(speed);
    item.dataset.rate = String(speed);
    item.setAttribute('data-playback-rate', String(speed));
    item.setAttribute('data-bsv-speed', String(speed));
  }

  function markNativeItemSelected(item) {
    item.classList.add('bsv-native-selected', 'active', 'selected', 'bpx-state-active');
    item.setAttribute('aria-selected', 'true');
    item.setAttribute('data-selected', 'true');
  }

  function clearNativeSelection(items) {
    items.forEach((item) => removeNativeSelectionFlags(item));
  }

  function updateNativeResultText(speed) {
    const label = formatNativeSpeed(speed);
    const selectors = [
      '.bpx-player-ctrl-playbackrate-result',
      '.bpx-player-ctrl-playbackrate .bpx-player-ctrl-btn-text',
      '.bilibili-player-video-btn-speed-name',
      '.bilibili-player-video-btn-speed .bilibili-player-iconfont + span',
      '[class*="playbackrate"][class*="result"]',
      '[class*="speed"][class*="name"]'
    ];

    Array.from(new Set(selectors.flatMap((selector) => Array.from(document.querySelectorAll(selector)))))
      .filter((el) => el && !el.closest('.bsv-panel'))
      .forEach((el) => {
        if ((el.textContent || '').trim()) el.textContent = label;
      });
  }

  function getInsertionReference(items, speed) {
    const sortedItems = items
      .map((item) => ({ item, speed: getSpeedFromItem(item) }))
      .filter((entry) => entry.speed !== null)
      .sort((a, b) => b.speed - a.speed);

    const lower = sortedItems.find((entry) => entry.speed < speed && !sameSpeed(entry.speed, speed));
    return lower ? lower.item : null;
  }

  function attachNativeItemFallbackHandler(item, speed) {
    if (item.__bsvHandler) item.removeEventListener('click', item.__bsvHandler);

    const handler = () => {
      window.setTimeout(() => {
        const video = getVisibleVideo();
        if (video) {
          try {
            video.playbackRate = speed;
            video.defaultPlaybackRate = speed;
          } catch (error) {
            console.warn('[BiliBili Speed] 原生倍速项点击后设置失败：', error);
          }
        }

        const menus = getNativeSpeedMenus();
        menus.forEach((menu) => {
          const items = getNativeSpeedItems(menu);
          const matched = items.find((candidate) => {
            const itemSpeed = getSpeedFromItem(candidate);
            return itemSpeed !== null && sameSpeed(itemSpeed, speed);
          });
          if (!matched) return;
          clearNativeSelection(items);
          markNativeItemSelected(matched);
        });
        updateNativeResultText(speed);
      }, 0);
    };

    item.__bsvHandler = handler;
    item.addEventListener('click', handler);
  }

  function ensureNativeSpeedItem(menu, speed) {
    const beforeItems = getNativeSpeedItems(menu);
    const matched = beforeItems.find((item) => {
      const itemSpeed = getSpeedFromItem(item);
      return itemSpeed !== null && sameSpeed(itemSpeed, speed);
    });

    if (matched) {
      setNativeItemLabel(matched, speed);
      if (matched.getAttribute('data-bsv-custom') === 'true') attachNativeItemFallbackHandler(matched, speed);
      return matched;
    }

    const template = beforeItems[0] || menu.firstElementChild;
    const item = template ? template.cloneNode(true) : document.createElement('div');
    item.removeAttribute('id');
    removeNativeSelectionFlags(item);
    item.setAttribute('role', item.getAttribute('role') || 'menuitem');
    item.setAttribute('tabindex', item.getAttribute('tabindex') || '0');
    item.setAttribute('data-bsv-custom', 'true');
    setNativeItemLabel(item, speed);
    attachNativeItemFallbackHandler(item, speed);

    const parent = template && template.parentElement ? template.parentElement : menu;
    const reference = getInsertionReference(getNativeSpeedItems(parent), speed);
    parent.insertBefore(item, reference || null);
    return item;
  }

  function syncNativeSpeedMenu(speed) {
    const normalized = normalizeSpeed(speed);
    if (normalized === null) return false;

    const menus = getNativeSpeedMenus();
    let touched = false;

    menus.forEach((menu) => {
      ensureNativeSpeedItem(menu, normalized);
      touched = true;
    });

    return touched;
  }

  function syncAllAddedSpeeds() {
    Array.from(state.addedSpeeds)
      .map(Number)
      .sort((a, b) => b - a)
      .forEach((speed) => syncNativeSpeedMenu(speed));
  }

  function addSpeedToNativeMenu(speed) {
    const normalized = normalizeSpeed(speed);
    if (normalized === null) {
      if (state.customInput) {
        state.customInput.setCustomValidity(`请输入 ${SPEED_RANGE_TEXT} 的数字`);
        state.customInput.reportValidity();
        window.setTimeout(() => state.customInput && state.customInput.setCustomValidity(''), 1200);
      }
      return false;
    }

    state.addedSpeeds.add(normalized);
    state.lastSpeed = normalized;
    if (state.customInput) state.customInput.value = formatSpeed(normalized);
    updateActivePreset();
    saveAddedSpeeds();
    syncNativeSpeedMenu(normalized);
    return true;
  }

  function clickNativeSpeedItem(speed) {
    const normalized = normalizeSpeed(speed);
    if (normalized === null) return false;

    const menus = getNativeSpeedMenus();
    for (const menu of menus) {
      const items = getNativeSpeedItems(menu);
      const item = items.find((candidate) => {
        const itemSpeed = getSpeedFromItem(candidate);
        return itemSpeed !== null && sameSpeed(itemSpeed, normalized);
      });
      if (!item) continue;

      item.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      clearNativeSelection(items);
      markNativeItemSelected(item);
      updateNativeResultText(normalized);
      return true;
    }

    return false;
  }

  function removeCustomNativeSpeedItems() {
    document.querySelectorAll('[data-bsv-custom="true"]').forEach((item) => {
      if (item.closest('.bsv-panel')) return;
      item.remove();
    });
  }

  function resetToDefaultSpeeds() {
    state.addedSpeeds.clear();
    state.lastSpeed = null;
    if (state.customInput) state.customInput.value = '';
    updateActivePreset();
    removeCustomNativeSpeedItems();
    writeStorage({
      [STORAGE_KEYS.speeds]: [],
      [STORAGE_KEYS.speed]: null
    });
  }

  function isFullscreenMode() {
    if (
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.mozFullScreenElement ||
      document.msFullscreenElement
    ) {
      return true;
    }

    const fullscreenSelectors = [
      '.bpx-player-container[data-screen="web"]',
      '.bpx-player-container[data-screen="full"]',
      '.bpx-player-container.bpx-state-web-fullscreen',
      '.bpx-player-container.bpx-state-fullscreen',
      '#bilibiliPlayer.mode-webfullscreen',
      '#bilibiliPlayer.mode-fullscreen',
      '.bilibili-player.mode-webfullscreen',
      '.bilibili-player.mode-fullscreen'
    ];

    return fullscreenSelectors.some((selector) => document.querySelector(selector));
  }

  function refreshPageState() {
    const hasVideo = Boolean(getVisibleVideo());
    const shouldShowPanel = hasVideo && !isFullscreenMode();
    setPanelVisible(shouldShowPanel);
    if (hasVideo) syncAllAddedSpeeds();
  }

  function scheduleRefresh() {
    if (state.refreshTimer) return;
    state.refreshTimer = window.setTimeout(() => {
      state.refreshTimer = null;
      if (location.href !== state.lastHref) {
        state.lastHref = location.href;
        setPanelVisible(false);
      }
      refreshPageState();
    }, 250);
  }

  function createButton(text, className = '') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `bsv-button ${className}`.trim();
    button.textContent = text;
    return button;
  }

  function createPanel() {
    const panel = document.createElement('section');
    panel.className = 'bsv-panel bsv-hidden';
    panel.setAttribute('aria-label', EXT_NAME);

    panel.innerHTML = `
      <div class="bsv-header">
        <div class="bsv-title" title="长按拖动">${EXT_NAME}</div>
        <button class="bsv-icon-button" type="button" title="收起 / 展开" aria-label="收起 / 展开">−</button>
      </div>
      <div class="bsv-body">
        <div class="bsv-presets" aria-label="预设倍速"></div>
        <div class="bsv-custom-row">
          <input class="bsv-input" type="number" min="${MIN_SPEED}" max="${MAX_SPEED.toFixed(1)}" step="0.01" placeholder="0.25-4.0" aria-label="自定义倍速" />
          <button class="bsv-button bsv-primary" type="button">应用</button>
        </div>
        <div class="bsv-footer">
          <button class="bsv-link-button" type="button">恢复默认</button>
        </div>
      </div>
    `;

    const body = panel.querySelector('.bsv-body');
    const collapseButton = panel.querySelector('.bsv-icon-button');
    const presetContainer = panel.querySelector('.bsv-presets');
    const applyButton = panel.querySelector('.bsv-primary');
    const resetButton = panel.querySelector('.bsv-link-button');
    const input = panel.querySelector('.bsv-input');

    PRESET_SPEEDS.forEach((speed) => {
      const button = createButton(`${formatSpeed(speed)}x`);
      button.dataset.speed = String(speed);
      button.addEventListener('click', () => addSpeedToNativeMenu(speed));
      presetContainer.appendChild(button);
      state.presetButtons.push(button);
    });

    applyButton.addEventListener('click', () => addSpeedToNativeMenu(input.value));
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') addSpeedToNativeMenu(input.value);
    });
    resetButton.addEventListener('click', resetToDefaultSpeeds);

    collapseButton.addEventListener('click', () => {
      const collapsed = !panel.classList.contains('bsv-collapsed');
      panel.classList.toggle('bsv-collapsed', collapsed);
      collapseButton.textContent = collapsed ? '+' : '−';
      writeStorage({ [STORAGE_KEYS.collapsed]: collapsed });
    });

    makePanelDraggable(panel, panel.querySelector('.bsv-title'));

    state.panel = panel;
    state.body = body;
    state.customInput = input;

    document.documentElement.appendChild(panel);
  }

  function makePanelDraggable(panel, handle) {
    if (!handle) return;

    const LONG_PRESS_MS = 45;
    const MOVE_CANCEL_PX = 10;
    let dragging = false;
    let pointerActive = false;
    let pointerId = null;
    let longPressTimer = null;
    let startX = 0;
    let startY = 0;
    let startLeft = 0;
    let startTop = 0;

    function clearLongPressTimer() {
      window.clearTimeout(longPressTimer);
      longPressTimer = null;
    }

    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== undefined && event.button !== 0) return;
      pointerActive = true;
      dragging = false;
      pointerId = event.pointerId;
      const rect = panel.getBoundingClientRect();
      startX = event.clientX;
      startY = event.clientY;
      startLeft = rect.left;
      startTop = rect.top;

      try {
        handle.setPointerCapture(event.pointerId);
      } catch {}

      clearLongPressTimer();
      longPressTimer = window.setTimeout(() => {
        if (!pointerActive || pointerId !== event.pointerId) return;
        dragging = true;
        panel.classList.add('bsv-dragging');
      }, LONG_PRESS_MS);
    });

    handle.addEventListener('pointermove', (event) => {
      if (!pointerActive || event.pointerId !== pointerId) return;

      const deltaX = event.clientX - startX;
      const deltaY = event.clientY - startY;
      if (!dragging && Math.hypot(deltaX, deltaY) > MOVE_CANCEL_PX) {
        pointerActive = false;
        clearLongPressTimer();
        try {
          handle.releasePointerCapture(event.pointerId);
        } catch {}
        return;
      }

      if (!dragging) return;
      event.preventDefault();
      const nextLeft = Math.min(window.innerWidth - 40, Math.max(8, startLeft + deltaX));
      const nextTop = Math.min(window.innerHeight - 40, Math.max(8, startTop + deltaY));
      panel.style.left = `${nextLeft}px`;
      panel.style.top = `${nextTop}px`;
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
    });

    function stopDragging(event) {
      const shouldSave = dragging;
      pointerActive = false;
      dragging = false;
      pointerId = null;
      clearLongPressTimer();
      panel.classList.remove('bsv-dragging');
      try {
        handle.releasePointerCapture(event.pointerId);
      } catch {}

      if (!shouldSave) return;
      const rect = panel.getBoundingClientRect();
      writeStorage({
        [STORAGE_KEYS.pos]: {
          left: Math.round(rect.left),
          top: Math.round(rect.top)
        }
      });
    }

    handle.addEventListener('pointerup', stopDragging);
    handle.addEventListener('pointercancel', stopDragging);
  }

  async function restorePanelState() {
    const data = await readStorage([STORAGE_KEYS.speed, STORAGE_KEYS.speeds, STORAGE_KEYS.pos, STORAGE_KEYS.collapsed]);

    const savedSpeeds = Array.isArray(data[STORAGE_KEYS.speeds]) ? data[STORAGE_KEYS.speeds] : [];
    savedSpeeds.forEach((speed) => {
      const normalized = normalizeSpeed(speed);
      if (normalized !== null) state.addedSpeeds.add(normalized);
    });

    const savedSpeed = normalizeSpeed(data[STORAGE_KEYS.speed]);
    if (savedSpeed !== null) {
      state.lastSpeed = savedSpeed;
      if (savedSpeed !== 1) state.addedSpeeds.add(savedSpeed);
      state.customInput.value = formatSpeed(savedSpeed);
      updateActivePreset();
    }

    const pos = data[STORAGE_KEYS.pos];
    if (pos && Number.isFinite(pos.left) && Number.isFinite(pos.top)) {
      state.panel.style.left = `${Math.min(window.innerWidth - 60, Math.max(8, pos.left))}px`;
      state.panel.style.top = `${Math.min(window.innerHeight - 60, Math.max(8, pos.top))}px`;
      state.panel.style.right = 'auto';
      state.panel.style.bottom = 'auto';
    }

    const collapsed = Boolean(data[STORAGE_KEYS.collapsed]);
    state.panel.classList.toggle('bsv-collapsed', collapsed);
    const collapseButton = state.panel.querySelector('.bsv-icon-button');
    if (collapseButton) collapseButton.textContent = collapsed ? '+' : '−';
  }

  function watchPageChanges() {
    const observer = new MutationObserver(scheduleRefresh);

    observer.observe(document.documentElement, {
      childList: true,
      subtree: true
    });

    document.addEventListener('fullscreenchange', refreshPageState);
    document.addEventListener('webkitfullscreenchange', refreshPageState);
    window.addEventListener('resize', refreshPageState);

    window.setInterval(refreshPageState, 1200);
  }

  async function init() {
    createPanel();
    await restorePanelState();
    refreshPageState();
    watchPageChanges();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
