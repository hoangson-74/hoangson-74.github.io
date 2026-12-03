'use strict';

(() => {
  if (window.top !== window.self) {
    document.body.replaceChildren();
    return;
  }
  const version = '0.9.24-remote';
  const previousProtocol = '0.9.22-remote';
  const operationTTL = 30 * 60 * 1000;
  const operationPrefix = 'crew-operation/';
  const assetRevision = '0.9.24-remote.10';
  const serviceWorkers = navigator.serviceWorker;
  const pageVersion = document.querySelector?.('meta[name="crew-mobile-version"]')?.content;
  if (/^https?:/.test(location.protocol) && (pageVersion !== version || typeof CrewWire === 'undefined' ||
      !document.querySelector('link[rel="stylesheet"][integrity]')?.sheet)) {
    serviceWorkers?.register('./sw.js', {updateViaCache: 'none'}).catch(() => {});
    document.getElementById('connection').textContent = 'CREW đang cập nhật. Hãy tải lại trang.';
    return;
  }
  const $ = id => document.getElementById(id);
  const ui = {
    connection: $('connection'), pair: $('pair'), sessions: $('sessions'), chat: $('chat'),
    projects: $('projects'), timeline: $('timeline'), pending: $('pending'), draft: $('draft'),
    messages: $('messages'), dialog: $('options')
  };
  const secure = window.isSecureContext && Boolean(crypto.subtle);
  const appleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = navigator.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches === true;
  const showInstallGuide = appleMobile && !standalone;
  const addressLinkHelp = 'Đây là liên kết cập nhật địa chỉ cho điện thoại đã ghép. Để ghép mới, trên Mac bấm Tạo mã thêm thiết bị.';
  const initialLink = takeLink();
  if (/^https?:/.test(location.protocol)) {
    const page = new URL(location.href);
    page.searchParams.set('build', assetRevision);
    history.replaceState(null, '', page);
  }

  function takeLink() {
    if (!location.hash) return null;
    const link = location.href;
    history.replaceState(null, '', location.pathname + location.search);
    return link;
  }

  let paired, pairing, connection, session, list, chat;
  let scan, pairBusy = false;
  let online = false, inFlight, mutating = false, mode = 'pair', connecting = false, retry = 0, timer, iteration = 0;
  const historyRows = new Map();
  const watchedCards = new Map();
  let cardsToCheck = [], readingPosition;
  let before = 0, missingBefore, offset = 0, listKey = '', dialogAction, toastTimer, taskVersion = 0;
  let loadingOlder = false;
  let pushRegistration, pushSubscription, vapid, pushKinds, deferredNotice;
  let pushMatches = false, pendingPushCheck = false, pushBusy = false, legacyPush;
  let focusItem, quotaTarget, returnTo = 'list', detailTab = 'conversation', detailOffset = 0;
  let alertOffset = 0, relationOffset = 0, overviewKey = '', alertKey = '', quotaKey = '';
  let mobileData, showFocus = false, panelRevision = 0;
  let macVersion, macCapabilities = [], workerVersion, workerTask, workerProbe = 0, pendingClientReport = false;
  const trackedOperations = new Map();
  const verifiedWorkerKey = 'crew-push-worker/' + new URL('./', location.href).pathname;
  try {
    const saved = localStorage.getItem(verifiedWorkerKey);
    if (saved === version || saved === previousProtocol) workerVersion = saved;
  } catch { /* Storage may be unavailable. */ }
  const updateMac = 'Cập nhật CREW trên Mac để xem Thông báo và chi tiết hạn mức';
  const unavailableCardStatus = 'Mở CREW trên Mac để xem kết quả của thẻ này.';
  const searchCollapsed = new Set();
  let legacyNotice = false;
  const collapsed = new Set(), drafts = new Map(), legacyDrafts = new Map();
  const clock = new Intl.DateTimeFormat('vi-VN', {hour: '2-digit', minute: '2-digit'});
  const calendar = new Intl.DateTimeFormat('vi-VN', {day: 'numeric', month: 'numeric'});
  const states = {idle: 'Sẵn sàng', done: 'Đã xong', running: 'Đang chạy', error: 'Gặp lỗi', needs: 'Chờ duyệt'};
  const pushSwitches = [...document.querySelectorAll('#push-kinds input')];
  const refusal = id => ['deny', 'decline', 'reject'].includes(id);
  const sameID = (left, right) => left?.toLowerCase() === right?.toLowerCase();
  const time = value => Number.isFinite(value) ? clock.format(value * 1000) : '';
  function resetTime(value) {
    const date = value * 1000;
    const day = calendar.format(date);
    return time(value) + (day === calendar.format(Date.now()) ? '' : ' ngày ' + day);
  }

  function text(tag, value, className) {
    const node = document.createElement(tag);
    node.textContent = value ?? '';
    if (className) node.className = className;
    return node;
  }
  function button(title, act, className) {
    const node = text('button', title, className);
    node.type = 'button';
    node.addEventListener('click', act);
    return node;
  }
  function removeLegacyContent() {
    let lastOpened;
    try {
      for (let index = localStorage.length - 1; index >= 0; index--) {
        const key = localStorage.key(index);
        const [kind, device, id] = key?.split('/') ?? [];
        if (kind !== 'crew-draft' && kind !== 'crew-open') continue;
        if (paired && sameID(device, paired.id)) {
          const value = localStorage.getItem(key);
          if (kind === 'crew-draft' && CrewWire.isID(id?.toLowerCase()) && value) legacyDrafts.set(id.toLowerCase(), value);
          if (kind === 'crew-open' && CrewWire.isID(value?.toLowerCase())) lastOpened = value;
        }
        localStorage.removeItem(key);
      }
    } catch { /* The app keeps only its connection credentials in persistent storage. */ }
    return lastOpened && legacyDrafts.has(lastOpened.toLowerCase()) ? lastOpened : undefined;
  }

  function show(message, offline = false) {
    $('startup-reload').hidden = true;
    ui.connection.textContent = message;
    ui.connection.classList.toggle('offline', offline);
    ui.connection.classList.toggle('quiet', online && !offline);
  }
  function toast(message) {
    $('toast').textContent = message;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4500);
  }
  function showMode(next) {
    mode = next;
    if (next !== 'pair') stopScan();
    document.body.classList.toggle('chat-open', next === 'chat');
    ui.pair.hidden = next !== 'pair';
    ui.sessions.hidden = next !== 'list';
    $('paired-install-tip').hidden = !paired || !showInstallGuide;
    ui.chat.hidden = next !== 'chat';
    $('notifications').hidden = next !== 'alerts';
    $('quotas').hidden = next !== 'quota';
    $('main-tabs').hidden = next === 'chat' || next === 'pair';
    for (const name of ['list', 'alerts', 'quota']) currentPage($('tab-' + name), next === name);
    $('back').hidden = next !== 'chat' && !(next === 'pair' && paired);
    $('new').hidden = next !== 'list';
    $('device').hidden = next === 'pair' || next === 'chat';
    closeMenus();
    showCompatibility();
    controls();
  }
  function currentPage(button, selected) {
    if (selected) button.setAttribute?.('aria-current', 'page');
    else button.removeAttribute?.('aria-current');
  }

  function controls() {
    const active = online && !mutating;
    const running = chat?.running === true;
    const handoffWaiting = chat && handoffPending(chat.id);
    const hasDraft = Boolean(ui.draft.value.trim());
    const canWrite = active && Boolean(chat) && !chat?.needsRecovery && hasDraft;
    $('new').disabled = !active || !list;
    $('handoff').disabled = !active || !chat || running || handoffWaiting;
    // Nút tròn: Gửi khi rảnh; khi agent chạy, có chữ thì Chen ngang, ô trống thì Dừng. Xếp hàng và Dừng nằm trong menu +.
    $('send').hidden = running;
    $('send').disabled = !canWrite;
    $('steer').hidden = !running || !hasDraft;
    $('steer').disabled = !canWrite || !chat?.steer;
    $('enqueue').disabled = !running || !canWrite;
    $('stop').hidden = !running || hasDraft;
    $('stop').disabled = !active;
    $('menu-stop').disabled = !running || !active;
    $('quota').disabled = !list;
    ui.draft.placeholder = running ? 'Chen ngang, hoặc bấm + để xếp hàng' : 'Nhắn cho agent…';
    $('enqueue-note').textContent = hasDraft ? 'Gửi khi agent xong lượt này' : 'Gõ tin trước, rồi chọn Xếp hàng';
    $('handoff-note').textContent = handoffWaiting ? 'Đang chờ kết quả bàn giao trên Mac'
      : running ? 'Dừng agent trước khi bàn giao' : 'Chuyển phiên cho tài khoản khác';
    $('undo').hidden = !chat?.staged;
    $('undo').disabled = !active;
    $('older').disabled = !active || loadingOlder;
    $('recovery').hidden = !chat?.needsRecovery;
    const modelIssue = chat?.geminiModelIssue;
    $('session-model-issue').hidden = !modelIssue;
    $('session-model-issue').textContent = modelIssue
      ? modelIssue.message + ' Trên Mac, mở phiên này và chọn Chỉnh model để gửi tiếp.'
      : '';
    $('resume').disabled = !active || modelIssue?.requiresChange === true;
    $('discard').disabled = !active;
    for (const node of document.querySelectorAll('#held-gemini button')) node.disabled = !active;
    $('resume').textContent = chat?.replaceGeminiConfirmation ? 'Mở hội thoại Gemini mới'
      : chat?.savedGeminiConfirmation ? 'Gửi tiếp từ bản chat trong CREW'
      : chat?.resendMessage ? 'Gửi lại' : 'Tiếp tục tin chờ';
    const quotaWarning = chat?.quotaWarning;
    $('session-quota-warning').hidden = !quotaWarning;
    $('session-quota-warning').textContent = quotaWarning
      ? quotaWarning.modelGroup + ' hết hạn mức' + (quotaWarning.resetsAt ? ' · Làm mới lúc ' + resetTime(quotaWarning.resetsAt) : '')
      : '';
    $('push').disabled = !active || pushBusy || pendingPushCheck;
    $('compose').hidden = detailTab !== 'conversation' || !online || !chat;
    for (const control of pushSwitches) control.disabled = !active;
    for (const node of document.querySelectorAll('.request button')) node.disabled = !active;
    updateDeadlines();
  }

  function validLink(raw) {
    try {
      const url = new URL(raw);
      if (url.origin !== location.origin || url.username || url.password
          || url.pathname.replace(/index\.html$/, '') !== location.pathname.replace(/index\.html$/, '')) return;
      const params = new URLSearchParams(url.hash.slice(1));
      if (['v', 'endpoint', 'code', 'key'].some(name => params.getAll(name).length > 1)) return;
      const value = {endpoint: params.get('endpoint'), id: params.get('code'), key: params.get('key')};
      if (params.get('v') !== '1' || !CrewWire.validEndpoint(value.endpoint)) return;
      if (value.id === null && value.key === null) return {endpoint: value.endpoint, update: true};
      if (!CrewWire.isID(value.id)) return;
      CrewWire.base64(value.key, 32);
      return value;
    } catch { return undefined; }
  }

  function pairView(value, note) {
    stopScan();
    pairing = value;
    $('pair-link').value = '';
    $('pair-link').hidden = $('pair-link-label').hidden = Boolean(value);
    $('pair-name').hidden = $('pair-name-label').hidden = value?.update === true;
    $('pair-button').textContent = value?.update ? 'Cập nhật địa chỉ' : 'Ghép thiết bị';
    $('pair-button').classList.toggle('primary', Boolean(value));
    $('change-pair-link').hidden = !value;
    $('pair-link-label').textContent = paired ? 'Hoặc dán liên kết từ Mac' : 'Hoặc dán liên kết ghép đôi';
    $('pair-link').placeholder = paired ? 'Dán liên kết ghép đôi hoặc cập nhật địa chỉ' : 'Dán liên kết ghép đôi từ Mac';
    $('pair-install-tip').hidden = Boolean(paired) || !showInstallGuide;
    $('pair-note').textContent = note ?? (value?.update ? 'Dùng khóa đã lưu trên điện thoại để nối lại với Mac.'
      : value ? 'Đặt tên để nhận ra điện thoại này trong CREW trên Mac.'
        : 'Trên Mac, mở CREW và bấm Tạo mã thêm thiết bị.');
    $('pair-name').value ||= /iPhone|iPad/.exec(navigator.userAgent)?.[0] ?? (/Android/.test(navigator.userAgent) ? 'Điện thoại Android' : 'Điện thoại');
    showMode('pair');
    pairControls();
  }

  function pairControls() {
    $('pair-form').hidden = Boolean(scan);
    $('scan-qr').hidden = Boolean(pairing || scan);
    $('scan-qr').disabled = !secure || pairBusy;
    $('change-pair-link').disabled = pairBusy;
    $('pair-button').disabled = !secure || pairBusy || Boolean(scan)
      || (!pairing && !$('pair-link').value.trim());
  }

  function presentLink(raw) {
    const code = raw && validLink(raw);
    if (!code) return false;
    if (pairBusy) return true;
    if (code.update && !paired) {
      pairView(undefined, addressLinkHelp);
      show('Chưa kết nối');
      return true;
    }
    pairView(code);
    show(code.update ? 'Sẵn sàng cập nhật địa chỉ' : 'Sẵn sàng ghép đôi');
    return true;
  }

  $('pair-link').addEventListener('input', pairControls);
  $('change-pair-link').addEventListener('click', () => {
    pairView();
    show(paired && online ? 'Đã kết nối với Mac' : 'Chưa kết nối');
  });
  $('pair-form').addEventListener('submit', event => {
    event.preventDefault();
    if (!secure || pairBusy || scan || mode !== 'pair') return;
    const raw = $('pair-link').value.trim();
    if (!pairing && !raw) return;
    const code = pairing ?? validLink(raw);
    if (!code) { show('Liên kết chưa đúng. Hãy sao chép liên kết mới từ Mac.', true); return; }
    return pairDevice(code);
  });

  async function pairDevice(code) {
    if (code.update && !paired) {
      pairView();
      show(addressLinkHelp, true);
      return;
    }
    pairBusy = true;
    pairView(code);
    ++taskVersion;
    connecting = false;
    const old = connection;
    connection = null;
    online = false;
    clearTimeout(timer);
    old?.close();
    show('Đang xác nhận mã với Mac…');
    let pending;
    try {
      if (code.update) {
        await workerTask;
        pending = resumeConnection(code.endpoint);
        if ((await pending.ready).ok !== true) throw Error();
        const updated = {...paired, endpoint: code.endpoint};
        await CrewWire.credentials(updated);
        paired = updated;
      } else {
        pending = new CrewWire.Connection(code.endpoint, 'pair', code, $('pair-name').value.trim());
        const accepted = await pending.ready;
        if (accepted.ok !== true || !CrewWire.isID(accepted.device)) throw Error();
        const device = {id: accepted.device, key: accepted.deviceKey, endpoint: code.endpoint};
        await CrewWire.credentials(device);
        paired = device;
      }
      pairing = null;
      if (!code.update) {
        drafts.clear();
        legacyDrafts.clear();
        legacyPush = undefined;
        collapsed.clear();
        session = focusItem = undefined;
      }
      clearViews();
      if (session) openSession(session, focusItem);
      else {
        showMode('list');
        if (deferredNotice) followNotice(deferredNotice);
      }
      deferredNotice = null;
      retry = 0;
    } catch {
      pairView(code);
      show(code.update ? 'Chưa cập nhật được địa chỉ. Hãy lấy liên kết cập nhật mới từ Mac.'
        : 'Chưa ghép được. Kiểm tra kết nối hoặc tạo mã thêm thiết bị trên Mac.', true);
    } finally {
      pending?.close();
      pairBusy = false;
      pairControls();
      if (mode !== 'pair') connect();
    }
  }

  function stopScan() {
    if (!scan) return;
    clearTimeout(scan.timer);
    const video = $('qr-video');
    video.srcObject?.getTracks().forEach(track => track.stop());
    video.srcObject = null;
    video.hidden = true;
    scan = null;
    $('qr-scanner').hidden = true;
    pairControls();
  }

  async function startScan() {
    if (!secure || mode !== 'pair' || pairBusy || scan || document.hidden) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof jsQR !== 'function') {
      show('Không mở được camera trên trình duyệt này. Bạn vẫn có thể dán liên kết ghép đôi từ Mac.', true);
      return;
    }
    const attempt = scan = {};
    const video = $('qr-video'), status = $('qr-status');
    const cameraError = 'Chưa mở được camera. Bạn có thể thử lại hoặc dán liên kết ghép đôi từ Mac.';
    status.textContent = 'Đang mở camera…';
    $('qr-scanner').hidden = false;
    pairControls();
    show(paired && online ? 'Đã kết nối với Mac' : 'Chưa kết nối');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({video: {facingMode: 'environment'}, audio: false});
      if (scan !== attempt) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      for (const track of stream.getVideoTracks()) {
        track.addEventListener('ended', () => {
          if (scan !== attempt) return;
          stopScan();
          show(cameraError, true);
        }, {once: true});
      }
      video.srcObject = stream;
      video.hidden = false;
      await video.play();
      if (scan !== attempt) return;
      status.textContent = paired ? 'Đưa mã QR từ CREW trên Mac vào khung hình.'
        : 'Đưa mã QR ghép thiết bị trên Mac vào khung hình.';
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d', {willReadFrequently: true});
      if (!context) throw Error('camera');
      function readFrame() {
        if (scan !== attempt) return;
        if (video.readyState >= 2 && video.videoWidth && video.videoHeight) {
          const scale = Math.min(1, 960 / Math.max(video.videoWidth, video.videoHeight));
          const width = Math.round(video.videoWidth * scale), height = Math.round(video.videoHeight * scale);
          if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
          }
          context.drawImage(video, 0, 0, width, height);
          const result = jsQR(context.getImageData(0, 0, width, height).data, width, height, {inversionAttempts: 'dontInvert'});
          if (result) {
            const code = validLink(result.data);
            if (code && (!code.update || paired)) {
              stopScan();
              pairDevice(code);
              return;
            }
            const note = code?.update && !paired ? addressLinkHelp
              : 'Hãy đưa đúng mã QR ghép thiết bị của CREW vào khung hình.';
            if (status.textContent !== note) status.textContent = note;
          }
        }
        attempt.timer = setTimeout(() => {
          try { readFrame(); }
          catch {
            stopScan();
            show(cameraError, true);
          }
        }, 150);
      }
      readFrame();
    } catch (error) {
      if (scan !== attempt) return;
      const denied = !video.srcObject && error?.name === 'NotAllowedError';
      stopScan();
      show(denied
        ? 'Chưa được phép dùng camera. Hãy cho phép camera hoặc dán liên kết ghép đôi từ Mac.'
        : cameraError, true);
    }
  }

  $('scan-qr').addEventListener('click', startScan);
  $('cancel-scan').addEventListener('click', stopScan);

  function lost(candidate) {
    if (connection !== candidate) return;
    if (mode === 'chat' && detailTab === 'conversation' && chat) {
      readingPosition = nearBottom() ? undefined : visibleMessage();
    }
    panelRevision++;
    connection = null;
    online = false;
    clearViews();
    if (!mutating || !trackedOperations.size) ui.dialog.close();
    controls();
    show('Mất kết nối với Mac · đang thử lại', true);
    schedule(Math.min(8000, 400 * 2 ** retry++));
  }

  function schedule(delay) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!online) connect(); else refresh();
    }, delay);
  }

  function resumeConnection(endpoint) {
    const client = clientCapabilities(previousProtocol);
    if (workerVersion === version) client.pushWorkerProvisional = true;
    return new CrewWire.Connection(endpoint, 'resume', paired, '', client);
  }

  async function connect() {
    if (connecting || !paired || mode === 'pair') return;
    const attempt = ++taskVersion;
    connecting = true;
    let candidate;
    try {
      // Worker detection is optional and bounded, even during a failed update.
      await workerTask;
      if (attempt !== taskVersion) return;
      candidate = resumeConnection(paired.endpoint);
      const reply = await candidate.ready;
      if (attempt !== taskVersion) { candidate.close(); return; }
      if (reply.ok !== true) throw Error();
      connection = candidate;
      candidate.socket.addEventListener('close', () => lost(candidate), {once: true});
      online = true;
      retry = 0;
      vapid = reply.vapid;
      pushKinds = reply.pushKinds;
      macVersion = reply.mobileVersion;
      macCapabilities = reply.capabilities ?? [];
      pendingClientReport = true;
      mobileData = undefined;
      renderPushKinds();
      showOperationStatus();
      showCompatibility();
      controls();
      updatePush(candidate);
      void restoreOperations();
      schedule(0);
    } catch {
      candidate?.close();
      if (attempt !== taskVersion) return;
      show('Mất kết nối với Mac · đang thử lại', true);
      schedule(Math.min(8000, 400 * 2 ** retry++));
    } finally {
      if (attempt === taskVersion) connecting = false;
    }
  }

  async function call(action, payload, onRejected) {
    const passive = ['list', 'chat', 'content', 'ping', 'details', 'notifications', 'clientCapabilities', 'cardStatus', 'pushStatus'].includes(action);
    if (!connection || !online || mutating || (passive && inFlight)) return null;
    const tracked = macCapabilities.includes('operationStatus') && ['handoff', 'resume', 'restoreHeldGemini'].includes(action);
    const backgroundHandoff = tracked && action === 'handoff';
    if (backgroundHandoff && handoffPending(payload.session)) return null;
    const exclusive = !passive && !backgroundHandoff;
    if (exclusive) { mutating = true; controls(); }
    const current = connection;
    if (!backgroundHandoff) while (inFlight) await inFlight.catch(() => {});
    if (connection !== current || !online) {
      if (exclusive) {
        mutating = false;
        controls();
        const message = 'Mac đã mất kết nối trước khi nhận thao tác.';
        if (onRejected) onRejected(message); else toast(message);
      }
      return null;
    }
    let pending;
    try {
      let response;
      if (tracked) {
        response = await followOperation(current, action, payload);
      } else {
        pending = inFlight = current.request(action, payload);
        response = await pending;
        if (connection !== current || !online) return null;
      }
      if (response.ok !== true) {
        if (onRejected) onRejected(response.error, response.errorCode, response); else if (!passive) toast(response.error || 'Chưa thực hiện được.');
        return null;
      }
      return response.value;
    } catch {
      current.close();
      lost(current);
      const message = 'Chưa có xác nhận từ Mac. Xem trạng thái phiên trước khi thử lại.';
      if (onRejected) onRejected(message); else if (!passive) toast(message);
      return null;
    } finally {
      if (inFlight === pending) inFlight = null;
      if (exclusive) mutating = false;
      if (!passive) schedule(60);
      controls();
    }
  }

  function handoffPending(target) {
    return Boolean(target) && [...trackedOperations.values()].some(entry =>
      entry.device === paired?.id && sameID(entry.handoffSession, target));
  }

  function showOperationStatus() {
    if (online) show(trackedOperations.size ? 'Đang theo dõi thao tác trên Mac…' : 'Đã kết nối với Mac');
  }

  function operationKey(device, operation) {
    return operationPrefix + device + '/' + operation;
  }

  function saveOperation(device, operation, expires, handoffSession) {
    const value = handoffSession ? JSON.stringify({expires, handoffSession}) : String(expires);
    try { localStorage.setItem(operationKey(device, operation), value); }
    catch { /* The open page can still poll if persistence is unavailable. */ }
  }

  function forgetOperation(device, operation) {
    try { localStorage.removeItem(operationKey(device, operation)); }
    catch { /* No persistent result to remove. */ }
  }

  function savedOperations(device) {
    const entries = [];
    try {
      for (let index = localStorage.length - 1; index >= 0; index--) {
        const key = localStorage.key(index);
        if (!key?.startsWith(operationPrefix)) continue;
        const [, owner, operation] = key.split('/');
        let saved;
        try { saved = JSON.parse(localStorage.getItem(key)); }
        catch { localStorage.removeItem(key); continue; }
        const expires = typeof saved === 'number' ? saved : saved?.expires;
        if (!CrewWire.isID(owner) || !CrewWire.isID(operation) || !Number.isFinite(expires) ||
            expires <= Date.now() || expires > Date.now() + operationTTL) localStorage.removeItem(key);
        else if (owner === device && !trackedOperations.has(operation)) {
          const handoffSession = CrewWire.isID(saved?.handoffSession) ? saved.handoffSession : undefined;
          entries.push({operation, expires, handoffSession});
        }
      }
    } catch { /* Storage can be disabled. */ }
    return entries.sort((a, b) => a.expires - b.expires);
  }

  const unknownOperation = 'Chưa biết kết quả thao tác. Hãy xem lại trạng thái phiên trên Mac.';

  function restoreOperations() {
    const device = paired?.id;
    const entries = savedOperations(device);
    if (!entries.length) return;
    if (!macCapabilities.includes('operationStatus')) {
      for (const {operation} of entries) forgetOperation(device, operation);
      toast(unknownOperation);
      return;
    }
    for (const {operation, expires, handoffSession} of entries) {
      void trackOperation(device, operation, handoffSession, async () => {
        const result = await pollOperation(device, operation, expires);
        if (paired?.id === device && mode !== 'pair') {
          toast(result.ok === true ? 'Mac đã hoàn tất thao tác trước khi tải lại.' : result.error);
        }
      });
    }
  }

  async function trackOperation(device, operation, handoffSession, work) {
    trackedOperations.set(operation, {device, handoffSession});
    showOperationStatus();
    controls();
    try { return await work(); }
    finally {
      trackedOperations.delete(operation);
      showOperationStatus();
      controls();
      if (online) schedule(0);
    }
  }

  async function operationRequest(candidate, name, values) {
    // The encrypted connection accepts one request at a time. Only the
    // individual exchange occupies it, never the wait for a receipt.
    while (inFlight) await inFlight.catch(() => {});
    if (connection !== candidate || !online) return;
    const pending = inFlight = candidate.request(name, values);
    try {
      const reply = await pending;
      if (connection === candidate && online) return reply;
    } catch {
      candidate.close();
      lost(candidate);
    } finally {
      if (inFlight === pending) inFlight = null;
    }
  }

  async function followOperation(initial, action, payload) {
    const operation = crypto.randomUUID();
    const device = paired.id;
    const expires = Date.now() + operationTTL;
    const handoffSession = action === 'handoff' ? payload.session?.toLowerCase() : undefined;
    // Keep the receipt and the opaque ID needed to disable this handoff
    // after reload. Never keep the request payload.
    saveOperation(device, operation, expires, handoffSession);
    return trackOperation(device, operation, handoffSession, async () => {
      const response = await operationRequest(initial, action, {...payload, operation});
      return pollOperation(device, operation, expires, response);
    });
  }

  async function pollOperation(device, operation, expires, response) {
    while (Date.now() < expires && paired?.id === device && mode !== 'pair') {
      if (response && (response.ok !== true || response.value?.pending !== true)) {
        forgetOperation(device, operation);
        return response;
      }
      if (response && response.value.operation !== operation) {
        forgetOperation(device, operation);
        break;
      }
      if (online && !macCapabilities.includes('operationStatus')) {
        forgetOperation(device, operation);
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 650));
      if (online && connection && !inFlight && paired?.id === device && macCapabilities.includes('operationStatus')) {
        response = await operationRequest(connection, 'operationStatus', {operation});
      }
    }
    if (Date.now() >= expires) forgetOperation(device, operation);
    return {ok: false, error: unknownOperation};
  }

  async function refresh() {
    if (!online || mode === 'pair') return;
    if (inFlight || mutating || loadingOlder) { schedule(160); return; }
    const viewVersion = panelRevision;
    if (pendingClientReport && workerVersion !== undefined && macCapabilities.includes('pushTargets')) {
      pendingClientReport = false;
      await call('clientCapabilities', {client: clientCapabilities()});
    }
    if (pendingPushCheck) {
      const candidate = connection, subscription = pushSubscription;
      const result = await call('pushStatus', {subscription: subscription?.toJSON()});
      if (online && connection === candidate && subscription === pushSubscription) {
        pendingPushCheck = false;
        pushMatches = result?.matches === true && sameID(result.device, paired?.id);
        renderPush();
      }
    }
    if (mode === 'list' || mode === 'quota' || !list || iteration++ % 12 === 0) {
      const page = offset, query = $('search').value.trim();
      const value = await call('list', {offset: page, query});
      if (value && page === offset && query === $('search').value.trim()) {
        list = value;
        if (mode === 'list') renderList();
        if (mode === 'quota') renderQuota();
        controls();
      }
    }
    if (panelRevision !== viewVersion) { schedule(0); return; }
    if (macCapabilities.includes('notifications') && (mode === 'alerts' || (!mobileData && pushKinds) || (mode !== 'chat' && iteration++ % 3 === 0))) {
      const page = alertOffset;
      const value = await call('notifications', {offset: page});
      if (!value && !mobileData && mode === 'alerts' && online) {
        $('notification-items').textContent = 'Chưa tải được thông báo. Đang thử lại…';
      }
      if (value && page === alertOffset) {
        mobileData = value;
        $('alert-dot').hidden = !value.count;
        if (mode === 'alerts') renderNotices();
      }
    }
    if (mode === 'chat' && session && panelRevision === viewVersion) {
      const target = session;
      const reading = readingPosition?.session === target ? readingPosition : undefined;
      const request = chatRequest(target);
      if (reading && !chat) {
        if (macCapabilities.includes('chatAnchors')) request.around = reading.item;
        else if (reading.position != null) request.before = reading.position + 16;
      }
      const data = await call('chat', request, () => {
        if (!online || session !== target || panelRevision !== viewVersion) return;
        readingPosition = undefined;
        drafts.delete(target);
        legacyDrafts.delete(target.toLowerCase());
        ui.draft.value = '';
        session = focusItem = undefined;
        clearViews();
        navigate(returnTo);
        toast('Phiên này không còn xem được trên điện thoại.');
      });
      if (data && session === target && panelRevision === viewVersion) {
        const firstPage = !chat;
        const oldDraft = legacyDrafts.get(target.toLowerCase());
        if (oldDraft !== undefined) {
          legacyDrafts.delete(target.toLowerCase());
          if (!drafts.has(target)) {
            drafts.set(target, oldDraft);
            ui.draft.value = oldDraft;
            grow();
          }
        }
        renderChat(data);
        if (reading && (restoreReadingPosition(reading, true) ||
            (firstPage && !data.items.some(row => sameID(row.id, reading.item))))) readingPosition = undefined;
        await refreshCardStatuses(target, viewVersion);
        if (missingBefore != null && detailTab === 'conversation' && panelRevision === viewVersion) {
          const gap = await call('chat', {...chatRequest(target), before: missingBefore});
          if (gap && panelRevision === viewVersion) {
            renderChat(gap, true);
            if (readingPosition && restoreReadingPosition(readingPosition, true)) readingPosition = undefined;
          }
        }
        if (detailTab !== 'conversation' && panelRevision === viewVersion) await loadDetails();
      }
    }
    if (panelRevision !== viewVersion) { schedule(0); return; }
    schedule(document.hidden ? 12000 : mode === 'chat' ? (chat?.running ? 650 : 1500) : 2400);
  }

  function statusLine(state, date, fallback = '') {
    const line = text('span', '', 'status-line');
    line.append(text('span', '', 'status-dot ' + (states[state] ? state : 'idle')));
    line.append(document.createTextNode([states[state] || fallback, time(date)].filter(Boolean).join(' · ')));
    return line;
  }

  function sessionEntry(row, open) {
    const entry = button('', open, 'session');
    entry.append(text('strong', row.title));
    const state = row.state || (row.waiting ? 'needs' : row.running ? 'running' : 'idle');
    entry.append(statusLine(state, row.updated));
    if (row.copy || row.pinned) entry.append(text('small', row.copy ? 'Bản sao' : 'Đã ghim', 'session-note'));
    return entry;
  }

  function renderList() {
    const query = $('search').value.trim();
    const key = JSON.stringify([list, query, [...(query ? searchCollapsed : collapsed)]]);
    if (key === listKey) return;
    listKey = key;
    const projects = list.projects.map(project => {
      const section = text('section', '', 'project');
      const header = document.createElement('header');
      header.append(text('h2', project.name));
      if (project.parent) header.append(text('p', project.parent, 'project-path'));
      const rows = text('div', '', 'project-list');
      let hiddenDepth = null;
      for (const [index, row] of project.rows.entries()) {
        const depth = Math.max(0, Math.min(row.depth, 5));
        if (hiddenDepth !== null && row.depth > hiddenDepth) continue;
        hiddenDepth = null;
        const next = project.rows[index + 1];
        const hasChildren = row.childCount > 0 || (row.childCount == null && next?.depth > row.depth);
        let count = row.childCount;
        if (count == null && !query) {
          let end = index + 1, direct = 0;
          for (; end < project.rows.length && project.rows[end].depth > row.depth; end++) {
            if (project.rows[end].depth === row.depth + 1) direct++;
          }
          const partial = end === project.rows.length && list.more && project === list.projects.at(-1);
          if (!partial) count = direct;
        }
        const hasVisibleBranch = next?.depth > row.depth;
        const folded = query ? searchCollapsed : collapsed;
        const closed = hasChildren && (!hasVisibleBranch || folded.has(row.id));
        if (closed && hasVisibleBranch) hiddenDepth = row.depth;
        const wrapper = text('div', '', 'tree-row');
        wrapper.style.setProperty('--depth', depth);
        if (depth) wrapper.classList.add('tree-child');
        if (hasChildren) {
          const toggle = button('', () => {
            if (!hasVisibleBranch) { openSession(row.id); return; }
            if (closed) folded.delete(row.id); else folded.add(row.id);
            renderList();
            document.getElementById('tree-' + row.id)?.focus({preventScroll: true});
          }, 'tree-toggle');
          toggle.id = 'tree-' + row.id;
          toggle.setAttribute('aria-label', (closed ? 'Mở' : 'Thu gọn') + ' phiên con của ' + row.title);
          toggle.setAttribute('aria-expanded', String(!closed));
          toggle.append(text('span', '', closed ? 'chevron' : 'chevron down'));
          wrapper.append(toggle);
        }
        const entry = sessionEntry(row, () => openSession(row.id));
        wrapper.append(entry);
        const indicator = text('span', '', 'tree-indicator');
        if (row.childStatus && states[row.childStatus]) {
          const dot = text('span', '', 'status-dot ' + row.childStatus);
          dot.setAttribute('role', 'img');
          dot.setAttribute('aria-label', 'Phiên con ' + states[row.childStatus].toLowerCase());
          indicator.append(dot);
        }
        if (count > 0) indicator.append(text('span', count + ' con', 'child-count'));
        else if (!hasChildren) indicator.append(text('span', '', 'chevron'));
        wrapper.append(indicator);
        rows.append(wrapper);
      }
      section.append(header, rows);
      return section;
    });
    ui.projects.replaceChildren(...(projects.length ? projects : [text('p', query ? 'Không tìm thấy phiên phù hợp.' : 'Chưa có phiên.', 'empty')]));
    $('waiting').textContent = list.waiting ? 'Chờ bạn ' + list.waiting : '';
    $('previous-page').hidden = !list.previous;
    $('next-page').hidden = !list.more;
  }

  $('search').addEventListener('input', () => {
    offset = 0;
    searchCollapsed.clear();
    if (online) schedule(120);
  });
  $('previous-page').addEventListener('click', () => { offset = Math.max(0, offset - 100); schedule(0); });
  $('next-page').addEventListener('click', () => { offset += 100; schedule(0); });

  function renderNotices() {
    const key = JSON.stringify(mobileData);
    if (alertKey === key) return;
    alertKey = key;
    const rows = mobileData.items.map(item => {
      const dest = item.kind === 'quota' ? () => navigate('quota', item.account) : () => openSession(item.session, item.item);
      const row = button('', dest, 'notice');
      const titles = {quota: (item.modelGroup || item.title) + ' hết hạn mức', needs: 'Cần duyệt', question: 'Cần trả lời',
        error: 'Phiên gặp lỗi', proposal: 'Cần xử lý trên Mac'};
      const reset = item.resetsAt ? 'Làm mới lúc ' + resetTime(item.resetsAt) : 'Xem hạn mức trên Mac';
      const dotClass = ['question', 'proposal'].includes(item.kind) ? 'needs' : item.kind;
      const title = text('strong', '', 'notice-title');
      title.append(text('span', '', 'status-dot ' + dotClass), document.createTextNode(titles[item.kind]));
      const detail = item.kind === 'quota' ? (item.modelGroup ? item.title + ' · ' : '') + reset : item.title;
      row.append(title, text('span', time(item.at), 'notice-time'), text('span', detail, 'notice-detail'),
        text('span', '', 'chevron'));
      return row;
    });
    $('notification-items').replaceChildren(...(rows.length ? rows : [text('p', 'Bạn chưa có thông báo.', 'empty')]));
    $('previous-notifications').hidden = alertOffset === 0;
    $('next-notifications').hidden = !mobileData.more;
  }

  $('previous-notifications').addEventListener('click', () => { alertOffset = Math.max(0, alertOffset - 30); schedule(0); });
  $('next-notifications').addEventListener('click', () => { alertOffset += 30; schedule(0); });
  function accountCard(account) {
    const block = text('article', '', 'account');
    block.tabIndex = -1;
    block.dataset.account = account.id;
    block.append(text('h2', account.name));
    if (account.exhausted) {
      const warning = text('p', '', 'status-line');
      warning.append(text('span', '', 'status-dot quota'), document.createTextNode('Hết hạn mức'));
      block.append(warning);
    }
    for (const group of account.exhaustedModelGroups ?? []) {
      const warning = text('p', '', 'status-line');
      warning.append(text('span', '', 'status-dot quota'), document.createTextNode(group + ' hết hạn mức'));
      block.append(warning);
    }
    if (!account.windows.length) block.append(text('p', 'Mac chưa có số liệu hạn mức.', 'account-line'));
    if (account.resetsAt && !account.windows.some(window => window.resetsAt === account.resetsAt)) {
      block.append(text('p', 'Làm mới lúc ' + resetTime(account.resetsAt), 'quota-meta'));
    }
    for (const window of account.windows) {
      const line = text('p', '', 'account-line');
      line.append(text('span', window.label), text('span', 'Còn ' + window.remaining + '%'));
      const progress = document.createElement('progress');
      progress.max = 100;
      progress.value = 100 - window.remaining;
      progress.setAttribute('aria-label', window.label + ' đã dùng');
      block.append(line, progress);
      if (window.resetsAt) block.append(text('p', 'Làm mới lúc ' + resetTime(window.resetsAt), 'quota-meta'));
    }
    if (account.checkedAt) block.append(text('p', 'Mac cập nhật lúc ' + time(account.checkedAt), 'quota-meta checked'));
    return block;
  }

  function renderQuota() {
    const legacy = !macCapabilities.includes('quotaEvents');
    const key = JSON.stringify([list.accounts, quotaTarget, legacy]);
    if (key === quotaKey) return;
    quotaKey = key;
    const rows = list.accounts.map(accountCard);
    const contents = rows.length ? [...rows] : [text('p', 'Chưa có tài khoản.', 'empty')];
    if (legacy) contents.unshift(text('p', 'Cập nhật CREW trên Mac để xem cảnh báo hết hạn mức và giờ làm mới.', 'project-detail'));
    $('accounts').replaceChildren(...contents);
    if (quotaTarget) {
      const selected = rows.find(row => sameID(row.dataset.account, quotaTarget));
      if (selected) {
        selected.classList.add('selected-account');
        selected.focus({preventScroll: true});
        selected.scrollIntoView({block: 'center'});
      }
    }
  }

  function clearViews() {
    list = chat = mobileData = undefined;
    historyRows.clear();
    watchedCards.clear();
    cardsToCheck = [];
    before = 0;
    missingBefore = undefined;
    listKey = overviewKey = alertKey = quotaKey = '';
    for (const id of ['projects', 'accounts', 'notification-items', 'relations', 'timeline', 'pending', 'focus-item', 'details-items']) {
      $(id).replaceChildren();
    }
    $('alert-dot').hidden = true;
    $('waiting').textContent = '';
    $('compose-status').textContent = '';
    if (mode === 'chat') {
      $('chat-title').textContent = 'Hội thoại';
      $('chat-status').textContent = 'Đang tải…';
      $('older').hidden = $('progress-tab').hidden = $('files-tab').hidden = true;
      $('previous-details').hidden = $('next-details').hidden = true;
    }
  }

  function navigate(next, account) {
    pairing = null;
    readingPosition = undefined;
    panelRevision++;
    quotaTarget = account;
    showMode(next);
    window.scrollTo?.(0, 0);
    if (next === 'quota' && list) renderQuota();
    if (next === 'alerts' && mobileData) renderNotices();
    if (next === 'alerts' && !macCapabilities.includes('notifications')) $('notification-items').textContent = updateMac;
    if (next === 'list' && list) renderList();
    schedule(0);
  }

  function openSession(id, item) {
    if (mode !== 'chat' && mode !== 'pair') returnTo = mode;
    panelRevision++;
    session = id;
    readingPosition = undefined;
    focusItem = item;
    showFocus = Boolean(item);
    ui.draft.value = drafts.get(id) ?? '';
    grow();
    $('compose-status').textContent = '';
    $('chat-title').textContent = 'Hội thoại';
    $('chat-status').textContent = 'Đang tải…';
    historyRows.clear();
    watchedCards.clear();
    cardsToCheck = [];
    missingBefore = undefined;
    before = relationOffset = 0;
    overviewKey = '';
    chat = undefined;
    for (const node of [ui.timeline, ui.pending, $('focus-item'), $('relations')]) node.replaceChildren();
    $('older').hidden = $('progress-tab').hidden = $('files-tab').hidden = true;
    switchDetails('conversation');
    showMode('chat');
    schedule(0);
  }

  function back() {
    if (mode === 'pair') {
      // A pairing form may have been opened to update the current address.
      pairing = null;
      showMode('list');
      wake();
    } else navigate(returnTo);
  }
  $('back').addEventListener('click', back);
  $('device').addEventListener('click', () => pairView());
  for (const tab of ['list', 'alerts', 'quota']) {
    $('tab-' + tab).addEventListener('click', () => navigate(tab));
  }

  function renderRelations(value) {
    const key = JSON.stringify([relationOffset, value]);
    if (key === overviewKey) return;
    overviewKey = key;
    const relations = $('relations');
    relations.replaceChildren();
    if (value?.parent) {
      const parent = button('', () => openSession(value.parent.id), 'parent-link');
      parent.append(text('span', 'Thuộc:'), text('strong', value.parent.title), text('span', '', 'chevron'));
      relations.append(parent);
    }
    if (value?.childCount) {
      const block = text('section', '', 'children');
      block.append(text('h2', 'Phiên con (' + value.childCount + ')'));
      for (const row of value.children) block.append(sessionEntry(row, () => openSession(row.id)));
      if (relationOffset > 0) block.append(button('Phiên con trước', () => pageRelations(-20), 'secondary'));
      if (value.more) block.append(button('Xem thêm phiên con', () => pageRelations(20), 'secondary'));
      relations.append(block);
    }
  }

  async function pageRelations(delta) {
    const target = session, page = relationOffset + delta;
    const value = await call('details', {session: target, section: 'relations', offset: page});
    if (value && session === target && mode === 'chat') {
      relationOffset = page;
      renderRelations(value);
    }
  }

  function switchDetails(tab) {
    detailTab = tab;
    detailOffset = 0;
    panelRevision++;
    $('details-items').replaceChildren();
    $('previous-details').hidden = $('next-details').hidden = true;
    for (const name of ['conversation', 'progress', 'files']) currentPage($(name + '-tab'), tab === name);
    ui.messages.hidden = tab !== 'conversation';
    $('details').hidden = tab === 'conversation';
    controls();
    if (mode === 'chat') schedule(0);
  }

  async function loadDetails() {
    const target = session, section = detailTab, offset = detailOffset, version = panelRevision;
    const value = await call('details', {session: target, section, offset});
    if (!value || panelRevision !== version) return;
    const rows = [];
    if (section === 'progress') {
      if (value.checkpoint) {
        const checkpoint = text('section', '', 'detail-block');
        checkpoint.append(text('h2', 'Mốc tiến độ'), text('p', value.checkpoint));
        rows.push(checkpoint);
      }
      if (value.plan || value.steps.length) {
        const plan = text('section', '', 'detail-block');
        plan.append(text('h2', 'Kế hoạch'));
        if (value.plan) plan.append(text('p', value.plan));
        for (const step of value.steps) {
          const state = step.state === 'completed' ? 'done' : step.state === 'pending' ? 'idle' : 'running';
          const line = text('div', '', 'detail-step');
          line.append(statusLine(state, null), text('p', step.text));
          plan.append(line);
        }
        rows.push(plan);
      }
    } else {
      for (const file of value.files) {
        const line = text('article', '', 'detail-file');
        const delta = [file.added == null ? '' : '+' + file.added, file.removed == null ? '' : '−' + file.removed].filter(Boolean).join(' ');
        line.append(text('strong', file.name), text('p', file.kind === 'attachment' ? 'Tệp đính kèm' : ['Tệp đã thay đổi', delta].filter(Boolean).join(' · ')));
        rows.push(line);
      }
    }
    if (!rows.length) rows.push(text('p', section === 'progress' ? 'Chưa có tiến độ được lưu.' : 'Phiên chưa ghi nhận tệp.', 'empty'));
    $('details-items').replaceChildren(...rows);
    $('previous-details').hidden = offset === 0;
    $('next-details').hidden = !value.more;
  }

  for (const tab of ['conversation', 'progress', 'files']) $(tab + '-tab').addEventListener('click', () => switchDetails(tab));
  function pageDetails(direction) {
    detailOffset += direction * (detailTab === 'progress' ? 40 : 30);
    panelRevision++;
    schedule(0);
  }
  $('previous-details').addEventListener('click', () => pageDetails(-1));
  $('next-details').addEventListener('click', () => pageDetails(1));

  function updateChatHeader(data) {
    $('chat-title').textContent = data.title;
    const status = $('chat-status');
    if (data.state) {
      status.replaceChildren(statusLine(data.state, data.updated));
      if (data.queued) status.append(document.createTextNode(' · ' + data.queued + ' tin chờ'));
    } else {
      status.textContent = data.running ? 'Đang chạy' : 'Đã xong lượt';
    }
    const name = list?.accounts.find(account => account.id === data.account)?.name;
    if (name) status.append(document.createTextNode(' · ' + name));
    $('progress-tab').hidden = $('files-tab').hidden = !data.relations;
    if (!relationOffset) renderRelations(data.relations);
  }

  function chatRequest(target) {
    const request = {session: target};
    if (focusItem) request.focus = focusItem;
    if (chat?.anchor) Object.assign(request, {anchorCount: chat.total, anchor: chat.anchor});
    return request;
  }

  function nearBottom() {
    return ui.messages.scrollHeight - ui.messages.scrollTop - ui.messages.clientHeight < 90;
  }

  function visibleMessage() {
    const viewport = ui.messages.getBoundingClientRect();
    for (const node of ui.messages.querySelectorAll('[data-row]')) {
      const row = node.getBoundingClientRect();
      if (row.bottom > viewport.top && row.top < viewport.bottom) {
        return {session, item: node.dataset.row, position: historyRows.get(node.dataset.row)?.position, inset: row.top - viewport.top};
      }
    }
  }

  function restoreReadingPosition(position, exact = false) {
    if (!position || position.session !== session) return false;
    const row = [...ui.messages.querySelectorAll('[data-row]')].find(node => sameID(node.dataset.row, position.item));
    if (!row) return false;
    ui.messages.scrollTop += row.getBoundingClientRect().top - ui.messages.getBoundingClientRect().top - position.inset;
    return !exact || Math.abs(row.getBoundingClientRect().top - ui.messages.getBoundingClientRect().top - position.inset) < 2;
  }

  const cardID = row => row.approval?.id ?? row.question?.id;
  function refreshCards(data, ordered) {
    const included = new Map([...chat.items, ...data.items, ...data.pending, ...(data.focus ? [data.focus] : [])]
      .filter(cardID).map(row => [cardID(row), row]));
    for (const [id, row] of included) {
      if (watchedCards.has(id) || (!row.status && (row.approval?.pending || row.approval?.choices.length || row.question?.pending))) {
        watchedCards.set(id, row);
      }
    }
    const rows = new Map(ordered.map(({row}) => [row.id, row]));
    cardsToCheck = [];
    for (const [id, row] of watchedCards) {
      if (!row.status && !included.has(id)) {
        const supported = macCapabilities.includes('cardStatus');
        if (supported) cardsToCheck.push(id);
        rows.set(row.id, {...row, checkingStatus: supported, statusUnavailable: !supported});
      } else rows.set(row.id, row);
    }
    for (const row of data.pending) rows.set(row.id, row);
    return rows;
  }

  async function refreshCardStatuses(target, viewVersion) {
    if (!cardsToCheck.length || !macCapabilities.includes('cardStatus')) return;
    const cards = cardsToCheck.slice(0, 16);
    const result = await call('cardStatus', {session: target, cards});
    if (!result || !chat || session !== target || panelRevision !== viewVersion) return;
    let changed = false;
    for (const id of cards) {
      const row = watchedCards.get(id);
      if (!row || row.status) continue;
      const status = result.cards[id];
      // Rotate unresolved cards so the same cards cannot monopolize a status batch.
      watchedCards.delete(id);
      if (status?.status) {
        const updated = {...row, status: status.status};
        watchedCards.set(id, updated);
        if (historyRows.has(row.id)) historyRows.get(row.id).row = updated;
        changed = true;
      } else watchedCards.set(id, row);
    }
    if (changed) renderChat(chat);
  }

  function renderChat(data, older = false) {
    const currentIDs = new Map(data.items.map((row, index) => [data.before + index, row.id]));
    const legacyRewind = !data.anchor && chat && (data.total < chat.total || [...historyRows.values()].some(({row, position}) =>
      currentIDs.has(position) && currentIDs.get(position) !== row.id));
    const rewound = data.rewound || legacyRewind;
    const initial = !chat || rewound;
    const bottom = nearBottom();
    const reading = !initial && !bottom ? visibleMessage() : undefined;
    const height = ui.messages.scrollHeight;
    if (rewound) {
      historyRows.clear();
      watchedCards.clear();
      older = false;
    }
    if (!older) {
      chat = data;
      updateChatHeader(data);
      renderHeldGemini(data.heldGemini ?? []);
    }
    before = initial ? data.before : Math.min(before, data.before);
    data.items.forEach((row, index) => historyRows.set(row.id, {row, position: data.before + index}));
    const ordered = [...historyRows.values()].sort((left, right) => left.position - right.position);
    missingBefore = undefined;
    let expected = before;
    for (const {position} of ordered) {
      if (position > expected) { missingBefore = position; break; }
      expected = position + 1;
    }
    const rows = refreshCards(data, ordered);
    const focus = data.focus || [...rows.values()].find(row => focusItem && sameID(row.id, focusItem));
    const pending = [], history = [];
    for (const row of rows.values()) {
      if (focus?.id === row.id) continue;
      if (!row.status && !row.statusUnavailable && (row.checkingStatus || row.approval?.choices.length || row.question?.pending)) pending.push([row]);
      else history.push(row);
    }
    reconcile($('focus-item'), focus ? [[focus]] : []);
    reconcile(ui.pending, pending);
    reconcile(ui.timeline, groups(history));
    $('older').hidden = before === 0;
    if (showFocus && focus) {
      $('focus-item').firstElementChild.scrollIntoView({block: 'nearest'});
      showFocus = false;
    } else if (showFocus && !focus) {
      toast('Yêu cầu này không còn trong phiên.');
      showFocus = false;
    } else if (initial && pending.length) ui.messages.scrollTop = 0;
    else if (bottom || rewound) ui.messages.scrollTop = ui.messages.scrollHeight;
    else if (!restoreReadingPosition(reading) && older) ui.messages.scrollTop += ui.messages.scrollHeight - height;
    controls();
  }

  function groups(items) {
    const result = [];
    for (const row of items) {
      const tool = row.role === 'tool' && !row.thinking && !row.approval && !row.question;
      if (tool && result.at(-1)?.tool) result.at(-1).push(row);
      else {
        const group = [row]; group.tool = tool;
        result.push(group);
      }
    }
    return result;
  }

  function reconcile(container, groups) {
    const existing = new Map([...container.children].map(node => [node.dataset.row, node]));
    let cursor = container.firstElementChild;
    for (const group of groups) {
      const row = group[0];
      const key = row.id;
      const value = JSON.stringify(group);
      let node = existing.get(key);
      if (node?.dataset.revision !== value) {
        const old = node;
        node = group.tool ? toolGroup(group) : itemCard(row);
        if (group.tool && old) node.open = old.open;
        node.dataset.row = key;
        node.dataset.revision = value;
        if (old === cursor) cursor = old.nextElementSibling;
        old?.remove();
      } else if (node === cursor) cursor = cursor.nextElementSibling;
      if (node.nextElementSibling !== cursor || node.parentNode !== container) container.insertBefore(node, cursor);
      existing.delete(key);
    }
    for (const unwanted of existing.values()) unwanted.remove();
  }

  function toolGroup(group) {
    const node = text('details', '', 'tool-group');
    node.append(text('summary', 'Công cụ · ' + group.length + ' bước'));
    for (const row of group) node.append(messageText(row));
    return node;
  }

  function itemCard(row) {
    if (row.proposal) {
      const card = text('article', '', 'message');
      card.append(text('strong', row.text), text('p', 'Mở CREW trên Mac để duyệt.'));
      return card;
    }
    if (row.approval) return approvalCard(row);
    if (row.question) return questionCard(row);
    const node = text('article', '', 'message ' + row.role);
    if (row.thinking) {
      const details = document.createElement('details');
      details.append(text('summary', row.seconds == null ? 'Đã suy nghĩ' : 'Đã suy nghĩ · ' + row.seconds + ' giây'));
      if (row.text) details.append(messageText(row));
      node.append(details);
    } else {
      if (row.speaker) node.append(text('span', [row.speaker, time(row.at)].filter(Boolean).join(' · '), 'message-label'));
      node.append(messageText(row));
    }
    return node;
  }

  function messageText(row) {
    const content = text('div', '');
    const paragraph = text('p', row.text);
    content.append(paragraph);
    if (row.more) {
      let offset = 0;
      const target = session;
      const more = button('Xem đầy đủ', async () => {
        more.disabled = true;
        const piece = await call('content', {session: target, item: row.id, offset});
        more.disabled = false;
        if (!piece || session !== target) return;
        if (offset === 0) paragraph.textContent = '';
        paragraph.append(document.createTextNode(piece.text));
        offset = piece.next;
        if (piece.next < 0) more.remove();
        else more.textContent = 'Xem tiếp';
      });
      content.append(more);
    }
    return content;
  }

  function updateDeadlines() {
    for (const label of document.querySelectorAll('[data-expires-at]')) {
      const seconds = Math.ceil(Number(label.dataset.expiresAt) - Date.now() / 1000);
      const expired = seconds <= 0;
      label.textContent = expired ? 'Hết hạn' : 'Còn ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
      if (expired) for (const node of label.closest('.request').querySelectorAll('button')) node.disabled = true;
    }
  }

  function approvalCard(row) {
    const card = text('article', '', 'request approval');
    const approval = row.approval;
    const hasExpiry = Number.isFinite(approval.expiresAt) && approval.expiresAt > 0;
    const hasDeadline = hasExpiry || approval.untilTurnEnds === true;
    const legacy = !macCapabilities.includes('verifiedApprovals') && (!macVersion || macVersion === '0.9.15');
    const heading = text('div', '', 'approval-heading');
    heading.append(text('strong', approval.title));
    if (!row.status && !row.checkingStatus && !row.statusUnavailable && (approval.pending ?? approval.choices.length)) {
      const duration = text('span', hasExpiry ? '' : approval.untilTurnEnds === true
        ? 'Đến khi lượt kết thúc' : 'Mac chưa cung cấp thời hạn', 'approval-time');
      if (hasExpiry) duration.dataset.expiresAt = approval.expiresAt;
      heading.append(duration);
    }
    card.append(heading);
    if (row.statusUnavailable) {
      card.append(text('p', unavailableCardStatus, 'project-detail'));
      return card;
    }
    if (row.checkingStatus) {
      card.append(text('p', 'Đang kiểm tra trạng thái trên Mac…', 'project-detail'));
      return card;
    }
    if (row.status) {
      const result = text('p', '', 'approval-result status-line');
      const expired = /Hết hiệu lực|Hết hạn/i.test(row.status);
      const refused = /Từ chối/i.test(row.status);
      const status = expired ? 'Hết hiệu lực' : refused ? row.status.replace(/^Từ chối/i, 'Đã từ chối') : 'Mac đã nhận quyết định';
      result.append(text('span', '', 'status-dot ' + (expired || refused ? 'idle' : 'done')), document.createTextNode(status));
      if (!expired && !refused && row.status !== 'Mac đã nhận quyết định') card.append(result, text('p', row.status, 'project-detail'));
      else card.append(result);
      if (approval.detail || approval.directory || approval.targets) {
        const details = document.createElement('details');
        details.append(text('summary', 'Xem yêu cầu'));
        appendApprovalDetails(details, approval);
        card.append(details);
      }
      return card;
    }
    appendApprovalDetails(card, approval);
    if (approval.risks.length) card.append(text('p', approval.risks.join(' · '), 'project-detail'));
    const onMac = approval.onMac || (!legacy && (approval.directoryVerified !== true || !approval.directory || !hasDeadline));
    if (legacy) card.append(text('p', 'Cập nhật CREW trên Mac để thấy thư mục chạy và thời hạn', 'project-detail'));
    if (onMac) card.append(text('p', 'Mở CREW trên Mac để duyệt.', 'project-detail'));
    const available = onMac ? approval.choices.filter(option => refusal(option.id)) : approval.choices;
    if (!available.length) return card;
    const phrase = available.some(option => !refusal(option.id)) ? approval.phrase : '';
    const reason = document.createElement('input');
    reason.placeholder = phrase ? 'Gõ ' + phrase + ' để xác nhận' : 'Lý do từ chối (tuỳ chọn)';
    reason.setAttribute('aria-label', reason.placeholder);
    if (phrase) card.append(reason);
    else {
      const note = document.createElement('details');
      note.append(text('summary', 'Thêm lý do từ chối'), reason);
      card.append(note);
    }
    const options = text('div', '', 'choices');
    const feedback = text('p', '', 'feedback');
    feedback.setAttribute('role', 'status');
    const target = session;
    const ordered = [...available].sort((left, right) => Number(refusal(right.id)) - Number(refusal(left.id)));
    for (const option of ordered) {
      const refuse = refusal(option.id);
      options.append(button(legacy ? option.title : (refuse ? 'Từ chối' : 'Cho phép'), async () => {
        if (phrase && !refuse && reason.value !== phrase) {
          reason.focus();
          feedback.textContent = 'Gõ ' + phrase + ' để xác nhận.';
          return;
        }
        if (!online) return;
        feedback.textContent = 'Đang gửi tới Mac…';
        const result = await call('approve', {session: target, card: approval.id, choice: option.id,
          reason: refuse || phrase ? reason.value : ''}, error => { feedback.textContent = error; });
        if (result && mode === 'chat' && session === target) {
          focusItem = row.id;
          showFocus = true;
          const accepted = {...row, status: refuse ? 'Đã từ chối' : 'Mac đã nhận quyết định'};
          reconcile($('focus-item'), [[accepted]]);
          card.remove();
        }
      }, refuse ? 'secondary' : 'primary'));
    }
    card.append(options, feedback);
    return card;
  }

  function appendApprovalDetails(card, approval) {
    if (approval.detail) {
      const label = /chạy lệnh|^bash$/i.test(approval.title) ? 'Lệnh' : 'Nội dung yêu cầu';
      card.append(text('p', label, 'approval-label'), text('pre', approval.detail));
    }
    if (approval.directory && approval.directoryVerified === true) {
      card.append(text('p', 'Thư mục thực thi', 'approval-label'), text('p', approval.directory, 'approval-folder'));
    }
    if (approval.targets) {
      card.append(text('p', 'Đường dẫn đích đã xác minh', 'approval-label'), text('pre', approval.targets));
    }
  }

  function questionCard(row) {
    const card = text('article', '', 'request');
    const question = row.question;
    card.append(text('strong', question.title));
    if (row.statusUnavailable) {
      card.append(text('p', unavailableCardStatus, 'project-detail'));
      return card;
    }
    if (row.checkingStatus) {
      card.append(text('p', 'Đang kiểm tra trạng thái trên Mac…', 'project-detail'));
      return card;
    }
    if (row.status || !question.pending) {
      if (row.status) card.append(text('span', row.status, 'project-detail'));
      return card;
    }
    if (question.onMac) card.append(text('p', 'Mở CREW trên Mac để trả lời câu hỏi này.'));
    const fields = [];
    for (const field of question.fields) {
      const box = document.createElement('fieldset');
      box.append(text('legend', field.title));
      if (field.detail) box.append(text('p', field.detail));
      const opts = [];
      const key = question.id + '/' + fields.length;
      for (const option of field.options) {
        const label = document.createElement('label'), input = document.createElement('input');
        input.type = field.multiple ? 'checkbox' : 'radio';
        input.name = key; input.value = option.id; input.checked = field.initial.includes(option.id);
        label.append(input, text('span', option.label + (option.detail ? ' · ' + option.detail : '')));
        opts.push(input);
        box.append(label);
      }
      const free = document.createElement('input');
      if (field.text) {
        free.placeholder = field.options.length ? 'Câu trả lời khác' : 'Nhập câu trả lời';
        free.setAttribute('aria-label', field.title);
        free.value = field.initial.filter(value => !field.options.some(o => o.id === value)).join(', ');
        box.append(free);
      }
      fields.push(() => {
        const selected = opts.filter(input => input.checked).map(input => input.value);
        const typed = free.value.trim();
        const value = typed ? (field.multiple ? [...selected, typed] : [typed]) : selected;
        return [field.id, value, field.required];
      });
      card.append(box);
    }
    const options = text('div', '', 'choices');
    if (!question.onMac) options.append(button('Trả lời', () => {
      const tuples = fields.map(read => read());
      if (tuples.some(([, values, required]) => required && !values.length)) { toast('Điền các câu trả lời bắt buộc.'); return; }
      call('answer', {session, card: question.id, answers: Object.fromEntries(tuples.map(([id, values]) => [id, values]))});
    }, 'primary'));
    options.append(button('Từ chối', () => call('answer', {session, card: question.id, decline: true})));
    card.append(options);
    return card;
  }

  $('older').addEventListener('click', async () => {
    const id = session, revision = panelRevision;
    if (loadingOlder || !online || !chat || before === 0) return;
    loadingOlder = true;
    controls();
    try {
      while (inFlight && panelRevision === revision) await inFlight.catch(() => {});
      if (panelRevision !== revision || !chat) return;
      const data = await call('chat', {...chatRequest(id), before});
      if (data && chat && panelRevision === revision) renderChat(data, true);
    } finally {
      loadingOlder = false;
      controls();
      schedule(0);
    }
  });

  function grow() {
    const field = ui.draft;
    if (!field.style) return;
    field.style.height = 'auto';
    field.style.height = Math.min(field.scrollHeight, 160) + 'px';
  }
  ui.draft.addEventListener('input', () => {
    if (ui.draft.value) drafts.set(session, ui.draft.value); else drafts.delete(session);
    grow();
    controls();
  });
  async function send(action) {
    if (!ui.draft.value.trim() || !session) return;
    const target = session, value = ui.draft.value;
    $('compose-status').textContent = '';
    const result = await call(action, {session: target, text: value}, error => { $('compose-status').textContent = error; });
    if (result && drafts.get(target) === value) drafts.delete(target);
    if (result && session === target && ui.draft.value === value) {
      ui.draft.value = '';
      grow();
      $('compose-status').textContent = action === 'steer' ? 'Mac đã nhận yêu cầu chen ngang.' :
        action === 'enqueue' ? 'Mac đã nhận tin để xếp hàng.' : 'Mac đã nhận tin.';
    }
    controls();
  }
  $('compose').addEventListener('submit', event => { event.preventDefault(); send('send'); });
  $('enqueue').addEventListener('click', () => send('enqueue'));
  $('steer').addEventListener('click', () => send('steer'));
  $('stop').addEventListener('click', () => call('stop', {session}));
  $('undo').addEventListener('click', () => call('undoSteer', {session, staged: chat?.staged}));
  $('resume').addEventListener('click', () => {
    const target = session;
    if (chat?.replaceGeminiConfirmation) return showGeminiReplacement(target, chat.replaceGeminiConfirmation);
    if (chat?.savedGeminiConfirmation) return showSavedGeminiChat(target, chat.savedGeminiConfirmation);
    if (chat?.resendMessage) return showGeminiResend(target, chat.resendMessage, chat.resendConfirmation);
    return call('resume', {session: target}, (error, code, response) => {
      if (code === 'geminiCurrentMissing') showGeminiReplacement(target, response.confirmation);
      else if (code === 'geminiConfirmationChanged' && response.savedGeminiConfirmation) {
        showSavedGeminiChat(target, response.savedGeminiConfirmation);
      }
      else toast(error);
    });
  });

  function renderHeldGemini(offers) {
    const panel = $('held-gemini'), target = session;
    const key = JSON.stringify([target, offers]);
    if (panel.dataset.offers === key) return;
    panel.dataset.offers = key;
    panel.hidden = offers.length === 0;
    panel.replaceChildren(...offers.map(offer => {
      const entry = text('div', '');
      if (offer.excerpt) entry.append(text('p', offer.excerpt, 'feedback'));
      entry.append(button('Đưa tin Gemini lại vào hàng chờ', () => {
        dialog('Khôi phục tin Gemini chưa gửi?', 'Đưa lại vào hàng chờ');
        $('options-fields').append(text('p', 'Tin và tệp đính kèm sẽ dùng đích Gemini hiện tại. CREW sẽ chờ bạn bấm Tiếp tục để gửi.'));
        $('confirm-options').disabled = false;
        dialogAction = () => call('restoreHeldGemini',
          {session: target, message: offer.message, confirmation: offer.confirmation, confirmed: true}, dialogError);
      }, 'secondary'));
      return entry;
    }));
  }

  function showGeminiResend(target, resendMessage, confirmation, notice) {
    dialog('Gửi lại tin cho Gemini?', 'Gửi lại');
    $('options-fields').append(text('p', 'CREW chưa xác định được kết quả. Nếu Gemini đã thực hiện thao tác, gửi lại có thể lặp thao tác đó.'));
    $('confirm-options').disabled = false;
    if (notice) dialogError(notice);
    dialogAction = () => call('resume', {session: target, resendMessage, confirmation}, (error, code, response) => {
      if (code === 'geminiConfirmationChanged' && response.resendConfirmation) {
        showGeminiResend(target, response.resendMessage, response.resendConfirmation, error);
      } else dialogError(error);
    });
  }

  function showGeminiReplacement(target, confirmation) {
    dialog('Mở hội thoại Gemini mới', 'Xác nhận mở hội thoại mới');
    $('options-fields').append(text('p', 'CREW giữ bản chat và các tin đang chờ. Tin Gemini chưa rõ kết quả sẽ được giữ riêng.'));
    $('confirm-options').disabled = false;
    dialogAction = () => call('resume', {session: target, replaceGemini: true, confirmation}, (error, code, response) => {
      if (code === 'geminiCurrentMissing') showGeminiReplacement(target, response.confirmation);
      dialogError(error);
    });
  }

  function showSavedGeminiChat(target, confirmation, notice) {
    dialog('Gửi tiếp từ bản chat trong CREW', 'Xác nhận gửi tiếp');
    $('options-fields').append(text('p', 'CREW không đối chiếu được phần lịch sử cũ trong Gemini. Tin chờ sẽ được gửi vào cùng hội thoại Gemini. CREW sẽ dùng lịch sử Gemini hiện tại làm mốc kiểm tra cho các lượt sau.'));
    $('confirm-options').disabled = false;
    if (notice) dialogError(notice);
    dialogAction = () => call('resume', {session: target, useSavedGeminiChat: true, confirmation}, (error, code, response) => {
      if (code === 'geminiConfirmationChanged' && response.savedGeminiConfirmation) {
        showSavedGeminiChat(target, response.savedGeminiConfirmation, error);
      } else dialogError(error);
    });
  }

  $('discard').addEventListener('click', () => showDiscard(session, chat?.discardConfirmation));
  function showDiscard(target, confirmation, notice) {
    dialog('Bỏ qua tin dở?', 'Bỏ qua');
    $('options-fields').append(text('p', 'Tin dở sẽ được bỏ qua. Tin khác đang chờ có thể tiếp tục chạy.'));
    $('confirm-options').disabled = false;
    if (notice) dialogError(notice);
    dialogAction = () => call('discard', {session: target, confirmed: true, confirmation}, (error, code, response) => {
      if (code === 'geminiConfirmationChanged' && response.discardConfirmation) {
        showDiscard(target, response.discardConfirmation, error);
      } else dialogError(error);
    });
  }

  function selectField(title, options) {
    const label = text('label', title);
    const select = document.createElement('select');
    const id = crypto.randomUUID();
    select.id = id; label.htmlFor = id;
    for (const [key, name] of options) {
      const option = text('option', name);
      option.value = key;
      select.append(option);
    }
    const field = text('div', '', 'select-field');
    field.append(select);
    $('options-fields').append(label, field);
    return select;
  }

  function dialog(title, submitTitle) {
    $('options-title').textContent = title;
    $('confirm-options').textContent = submitTitle ?? '';
    $('confirm-options').hidden = !submitTitle;
    closeMenus();
    $('options-fields').replaceChildren();
    $('options-error').textContent = '';
    if (!ui.dialog.open) ui.dialog.showModal();
  }

  function chooseAccount(excluded, accounts = list?.accounts ?? []) {
    return selectField('Tài khoản', accounts.filter(a => a.id !== excluded && (excluded == null || a.ready !== false)).map(account => {
      const remaining = account.windows.filter(w => !w.modelGroup).map(w => w.remaining);
      return [account.id, account.name + (remaining.length ? ' · Còn ' + Math.min(...remaining) + '%' : '')];
    }));
  }
  $('new').addEventListener('click', () => {
    dialog('Phiên mới', 'Tạo phiên');
    const folder = selectField('Thư mục gần đây', (list?.folders ?? []).map(f => [f.id, f.name]));
    const account = chooseAccount();
    $('confirm-options').disabled = !folder.options.length || !account.options.length;
    dialogAction = () => call('new', {folder: folder.value, account: account.value}, dialogError);
  });
  $('handoff').addEventListener('click', () => showHandoff(chat));
  function showHandoff(current, accounts) {
    if (handoffPending(current.id)) return;
    dialog('Bàn giao', 'Làm tiếp');
    const account = chooseAccount(current.account, accounts);
    $('confirm-options').disabled = !account.options.length;
    if (current.confirmLinked) {
      $('options-fields').append(text('p', 'Mỗi tài khoản giữ lịch sử riêng. Tài khoản nhận được bản tóm tắt.'));
    }
    dialogAction = () => requestHandoff({session: current.id, account: account.value,
      confirmLinked: current.confirmLinked === true, handoffState: current.handoffState});
  }

  function requestHandoff(payload) {
    const accounts = list?.accounts;
    const background = macCapabilities.includes('operationStatus');
    const view = panelRevision;
    const device = paired?.id;
    if (background) ui.dialog.close();
    const completion = call('handoff', payload, (error, code, response) => {
      if (background && paired?.id !== device) return;
      if (background && (panelRevision !== view || ui.dialog.open)) {
        toast(error);
        return;
      }
      if ((code === 'geminiSourceMissing' || code === 'geminiDestinationMissing') && response.confirmation) {
        const useSavedGeminiSource = response.useSavedGeminiSource === true;
        const startNewGemini = response.startNewGemini === true;
        dialog(useSavedGeminiSource ? 'Bàn giao từ bản chat trong CREW' : 'Mở hội thoại Gemini mới',
          useSavedGeminiSource ? 'Xác nhận bàn giao' : 'Xác nhận mở hội thoại mới');
        const descriptions = [];
        if (useSavedGeminiSource) descriptions.push('CREW chưa xác minh được hội thoại nguồn Gemini. Tin Gemini chưa rõ kết quả sẽ được giữ riêng.');
        if (startNewGemini) descriptions.push('CREW sẽ mở hội thoại Gemini mới.');
        descriptions.push('Tài khoản nhận sẽ dùng bản chat đã lưu. Các tin đang chờ vẫn được giữ.');
        $('options-fields').append(text('p', descriptions.join(' ')));
        if (payload.confirmation && payload.confirmation !== response.confirmation) {
          dialogError('Phiên đã thay đổi. Hãy xem lại và xác nhận.');
        }
        dialogAction = () => requestHandoff({...payload, useSavedGeminiSource, startNewGemini, confirmation: response.confirmation});
      } else if (code === 'geminiConfirmationChanged') {
        if (response.handoffState) showHandoff({...chat, ...response, id: payload.session}, accounts);
        else {
          ui.dialog.close();
          toast(error);
          return;
        }
        dialogError(error);
      } else if (background) {
        toast(error);
      } else {
        dialogError(error);
      }
    });
    if (!background) return completion;
    void completion.then(result => {
      if (result && paired?.id === device) toast('Mac đã hoàn tất bàn giao.');
    });
  }
  $('quota').addEventListener('click', () => navigate('quota', chat?.account));
  $('menu-stop').addEventListener('click', () => call('stop', {session}));

  // Menu nhỏ: ⋯ ở thanh trên (phiên), + ở ô soạn (xếp hàng, dừng).
  const menus = [['more', 'session-menu', 'below'], ['plus', 'compose-menu', 'above']];
  function closeMenus() {
    for (const [trigger, menu] of menus) {
      $(menu).hidden = true;
      $(trigger).ariaExpanded = 'false';
    }
  }
  for (const [trigger, menu, side] of menus) {
    $(trigger).addEventListener('click', event => {
      event.stopPropagation();
      const node = $(menu), open = node.hidden;
      closeMenus();
      if (!open) return;
      const box = $(trigger).getBoundingClientRect();
      node.style.top = node.style.bottom = node.style.left = node.style.right = '';
      if (side === 'below') {
        node.style.top = Math.round(box.bottom + 4) + 'px';
        node.style.right = Math.max(12, Math.round(innerWidth - box.right)) + 'px';
      } else {
        node.style.bottom = Math.round(innerHeight - box.top + 8) + 'px';
        node.style.left = Math.max(12, Math.round(box.left)) + 'px';
      }
      node.hidden = false;
      $(trigger).ariaExpanded = 'true';
      node.querySelector('button:not(:disabled)')?.focus({preventScroll: true});
    });
    $(menu).addEventListener('click', event => { if (event.target.closest('button')) closeMenus(); });
  }
  document.addEventListener('click', event => {
    if (!event.target.closest?.('.menu')) closeMenus();
  });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') closeMenus(); });

  function dialogError(error) { $('options-error').textContent = error; }
  $('close-options').addEventListener('click', () => ui.dialog.close());
  $('options-form').addEventListener('submit', async event => {
    event.preventDefault();
    $('confirm-options').disabled = true;
    if (!dialogAction) { ui.dialog.close(); return; }
    const result = await dialogAction();
    $('confirm-options').disabled = false;
    if (!result) return;
    ui.dialog.close();
    if (result.session) openSession(result.session);
  });

  function renderPushKinds() {
    $('push-kinds').hidden = !Array.isArray(pushKinds);
    for (const control of pushSwitches) control.checked = pushKinds?.includes(control.value) === true;
  }

  $('push-kinds').addEventListener('change', async () => {
    const kinds = pushSwitches.filter(control => control.checked).map(control => control.value);
    const reply = await call('pushPreferences', {kinds});
    if (reply?.kinds) pushKinds = reply.kinds;
    renderPushKinds();
  });

  function renderPush() {
    $('push').hidden = !pushRegistration;
    $('push').textContent = pushMatches ? 'Tắt thông báo đẩy' : 'Bật thông báo đẩy';
    controls();
  }

  async function updatePush(candidate) {
    if (!serviceWorkers || !('PushManager' in window)) return;
    pushRegistration = pushSubscription = undefined;
    pushMatches = false;
    pendingPushCheck = false;
    renderPush();
    try {
      const registration = await serviceWorkers.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (!online || connection !== candidate) return;
      pushRegistration = registration;
      pushSubscription = subscription;
      pendingPushCheck = Boolean(subscription) && macCapabilities.includes('pushStatus');
      pushMatches = Boolean(subscription) && !pendingPushCheck && sameID(legacyPush?.device, paired?.id)
        && legacyPush?.endpoint === subscription.endpoint;
      renderPush();
      if (pendingPushCheck) schedule(0);
    } catch { /* Notification support is optional and separate from connection. */ }
  }
  $('push').addEventListener('click', async () => {
    if (!online || !pushRegistration || pushBusy || pendingPushCheck) return;
    const candidate = connection, registration = pushRegistration, current = pushSubscription;
    pushBusy = true;
    controls();
    try {
      if (pushMatches && current) {
        if (!await call('push', {enabled: false})) return;
        pushMatches = false;
        legacyPush = undefined;
        await current.unsubscribe();
      } else {
        const applicationServerKey = CrewWire.base64(vapid, 65);
        let sub = current;
        const currentKey = sub?.options?.applicationServerKey;
        if (currentKey && (currentKey.byteLength !== applicationServerKey.length ||
            new Uint8Array(currentKey).some((byte, index) => byte !== applicationServerKey[index]))) {
          await sub.unsubscribe();
          sub = null;
        }
        if (!online || connection !== candidate) return;
        sub ??= await registration.pushManager.subscribe({userVisibleOnly: true, applicationServerKey});
        if (connection === candidate && await call('push', {enabled: true, subscription: sub.toJSON()})) {
          if (!macCapabilities.includes('pushStatus')) legacyPush = {device: paired.id, endpoint: sub.endpoint};
        }
      }
    } catch { toast('Chưa bật được thông báo. Trên iPhone, mở CREW từ màn hình chính và cho phép thông báo.'); }
    finally {
      if (online && connection === candidate) await updatePush(candidate);
      pushBusy = false;
      controls();
    }
  });

  function wake() {
    if (mode === 'pair') return;
    if (online) schedule(0);
    else connect();
  }
  function clientCapabilities(protocol = macVersion === version ? version : previousProtocol) {
    const capabilities = ['approvalDetails'];
    const targeted = workerVersion === version || workerVersion === previousProtocol;
    if (targeted) capabilities.push('pushTargets');
    // Both workers open the same targeted push payloads. Advertise that
    // common protocol to 0.9.23, independent of the installed asset revision.
    const compatibleWorker = targeted && protocol === previousProtocol ? previousProtocol : workerVersion;
    return {version: protocol, workerVersion: compatibleWorker, capabilities};
  }

  function showCompatibility() {
    const banner = $('compatibility');
    const messages = [];
    if (online && macCapabilities.includes('pushTargets')) legacyNotice = false;
    if (legacyNotice && mode === 'list') messages.push('Thông báo này chưa có đích mở. Hãy cập nhật CREW trên Mac.');
    else if (online && !macCapabilities.includes('notifications')) messages.push(updateMac + '.');
    else if (online && !macCapabilities.includes('pushTargets') && macVersion !== version) messages.push('Hãy cập nhật CREW trên Mac và điện thoại để dùng cùng phiên bản.');
    if (workerVersion && workerVersion !== version && workerVersion !== previousProtocol) messages.push('CREW trên điện thoại đang cập nhật. Hãy tải lại trang.');
    banner.textContent = messages.join(' ');
    banner.hidden = !messages.length;
  }

  function rememberWorker(identified) {
    workerVersion = identified;
    try {
      if (identified === version || identified === previousProtocol) localStorage.setItem(verifiedWorkerKey, identified);
      else localStorage.removeItem(verifiedWorkerKey);
    } catch { /* Keep the verified version in this page. */ }
    showCompatibility();
    pendingClientReport = true;
    if (online) schedule(0);
    else if (!connecting) void connect();
  }

  async function identifyWorker() {
    if (!serviceWorkers) return;
    const probe = ++workerProbe;
    const controller = serviceWorkers.controller;
    let channel;
    let deadline;
    try {
      const identified = await Promise.race([
        new Promise(resolve => { deadline = setTimeout(resolve, 500); }),
        (async () => {
          const worker = controller ?? (await serviceWorkers.getRegistration())?.active;
          return new Promise(resolve => {
            // A registration still installing may claim the tab before the deadline.
            if (!worker || probe !== workerProbe || controller !== serviceWorkers.controller) return;
            channel = new MessageChannel();
            channel.port1.onmessage = ({data}) => {
              resolve(data?.capabilities?.includes('pushTargets') && typeof data.version === 'string' ? data.version : 'legacy');
            };
            worker.postMessage({type: 'crew-worker-version'}, [channel.port2]);
          });
        })()
      ]).catch(() => undefined);
      if (identified !== undefined && probe === workerProbe && controller === serviceWorkers.controller) {
        rememberWorker(identified);
      }
    } finally {
      clearTimeout(deadline);
      channel?.port1.close();
      // Registration lookup can complete even after the probe has timed out.
      if (probe === workerProbe) ++workerProbe;
    }
  }

  window.addEventListener('online', wake);
  window.addEventListener('offline', () => {
    const current = connection;
    if (current) { current.close(); lost(current); }
  });
  window.addEventListener('pageshow', wake);
  function followNotice(link) {
    try {
      if (!link) return false;
      const params = new URL(link).hash.slice(1);
      if (!params.startsWith('open=')) return false;
      const target = new URLSearchParams(params);
      if (paired && mode !== 'pair') {
        const id = target.get('id'), item = target.get('item');
        if (target.get('open') === 'quota' && CrewWire.isID(id)) navigate('quota', id);
        else if (target.get('open') === 'session' && CrewWire.isID(id)) openSession(id, CrewWire.isID(item) ? item : undefined);
        else if (target.get('open') === 'list') {
          legacyNotice = target.get('update') === '1';
          navigate('list');
          showCompatibility();
        }
        else navigate('alerts');
      } else deferredNotice = link;
      return true;
    } catch { return false; }
  }
  window.addEventListener('hashchange', () => {
    const link = takeLink();
    if (!followNotice(link)) presentLink(link);
  });
  serviceWorkers?.addEventListener('message', event => {
    if (event.data?.type === 'crew-open-notification') {
      followNotice(location.origin + location.pathname + event.data.target);
      wake();
    }
  });
  serviceWorkers?.addEventListener('controllerchange', () => {
    workerTask = identifyWorker();
  });
  window.addEventListener('pagehide', stopScan);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopScan();
    else wake();
  });

  async function start() {
    if (!secure) {
      pairView();
      show('Hãy mở liên kết CREW bằng HTTPS.', true);
      return;
    }
    $('install-tip').hidden = !showInstallGuide;
    if (serviceWorkers) {
      void Promise.resolve().then(() => serviceWorkers.register('./sw.js', {updateViaCache: 'none'})).catch(() => {});
      workerTask = identifyWorker();
    }
    try { paired = await CrewWire.credentials(); }
    catch { show('Trình duyệt chưa cho phép lưu thiết bị đã ghép.', true); }
    const restoreSession = removeLegacyContent();
    if (presentLink(initialLink)) return;
    if (paired) {
      showMode('list');
      if (!followNotice(deferredNotice || initialLink) && restoreSession) openSession(restoreSession);
      deferredNotice = null;
      connect();
    } else {
      pairView();
      show('Chưa kết nối');
    }
  }
  window.setInterval?.(updateDeadlines, 1000);
  start();
})();
