'use strict';

(() => {
  if (window.top !== window.self) {
    document.body.replaceChildren();
    return;
  }
  const $ = id => document.getElementById(id);
  const ui = {
    connection: $('connection'), pair: $('pair'), sessions: $('sessions'), chat: $('chat'),
    projects: $('projects'), timeline: $('timeline'), pending: $('pending'), draft: $('draft'),
    messages: $('messages'), dialog: $('options')
  };
  const initialLink = takeLink();

  function takeLink() {
    if (!location.hash) return null;
    const link = location.href;
    history.replaceState(null, '', location.pathname + location.search);
    return link;
  }

  let paired, pairing, connection, session, list, chat;
  let online = false, inFlight, mutating = false, mode = 'pair', connecting = false, retry = 0, timer, iteration = 0;
  let previousRows = [], before = 0, offset = 0, listKey = '', dialogAction, toastTimer, taskVersion = 0;
  let pushRegistration, pushSubscription, vapid;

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
  function storage(key, value) {
    try {
      if (value === undefined) return localStorage.getItem(key);
      else if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch { return null; }
  }
  function draftKey() { return 'crew-draft/' + paired?.id + '/' + session; }

  function show(message, offline = false) {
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
    document.body.classList.toggle('chat-open', next === 'chat');
    ui.pair.hidden = next !== 'pair';
    ui.sessions.hidden = next !== 'list';
    ui.chat.hidden = next !== 'chat';
    $('back').hidden = next !== 'chat' && !(next === 'pair' && paired);
    $('new').hidden = next !== 'list';
    closeMenus();
    controls();
  }
  function controls() {
    const active = online && !mutating;
    const running = chat?.running === true;
    const hasDraft = Boolean(ui.draft.value.trim());
    const canWrite = active && Boolean(chat) && !chat?.needsRecovery && hasDraft;
    $('new').disabled = !active || !list;
    $('handoff').disabled = !active || !chat || running;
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
    $('handoff-note').textContent = running ? 'Dừng agent trước khi bàn giao' : 'Chuyển phiên cho tài khoản khác';
    $('undo').hidden = !chat?.staged;
    $('undo').disabled = !active;
    $('older').disabled = !active;
    $('recovery').hidden = !chat?.needsRecovery;
    $('resume').disabled = $('discard').disabled = !active;
    $('push').disabled = !active;
    for (const node of document.querySelectorAll('.request button')) node.disabled = !active;
  }

  function validLink(raw) {
    try {
      const url = new URL(raw);
      if (url.origin !== location.origin || url.pathname.replace(/index\.html$/, '') !== location.pathname.replace(/index\.html$/, '')) return;
      const params = new URLSearchParams(url.hash.slice(1));
      const value = {endpoint: params.get('endpoint'), id: params.get('code'), key: params.get('key')};
      if (params.get('v') !== '1' || !CrewWire.validEndpoint(value.endpoint)) return;
      if (value.id === null && value.key === null) return {endpoint: value.endpoint, update: true};
      if (!CrewWire.isID(value.id)) return;
      CrewWire.base64(value.key, 32);
      return value;
    } catch { return undefined; }
  }

  function pairView(value, note) {
    pairing = value;
    $('pair-link').value = '';
    $('pair-link').hidden = $('pair-link-label').hidden = Boolean(value);
    $('pair-name').hidden = $('pair-name-label').hidden = value?.update === true;
    $('pair-button').textContent = value?.update ? 'Cập nhật địa chỉ' : 'Kết nối';
    $('pair-note').textContent = note ?? (value?.update ? 'Dùng khóa đã lưu trên điện thoại để nối lại với Mac.'
      : value ? 'Đặt tên để nhận ra điện thoại này trong CREW trên Mac.' : 'Quét hoặc dán liên kết từ CREW trên Mac.');
    $('pair-name').value ||= /iPhone|iPad/.exec(navigator.userAgent)?.[0] ?? (/Android/.test(navigator.userAgent) ? 'Điện thoại Android' : 'Điện thoại');
    showMode('pair');
  }

  function presentLink(raw) {
    const code = raw && validLink(raw);
    if (!code) return false;
    pairView(code);
    show(code.update ? 'Sẵn sàng cập nhật địa chỉ' : 'Sẵn sàng ghép đôi');
    return true;
  }

  $('pair-form').addEventListener('submit', async event => {
    event.preventDefault();
    if ($('pair-button').disabled) return;
    const code = pairing ?? validLink($('pair-link').value.trim());
    if (!code) { show('Liên kết chưa đúng. Hãy sao chép liên kết mới từ Mac.', true); return; }
    $('pair-link').value = '';
    if (code.update && !paired) {
      pairView();
      show('Điện thoại này cần mã thêm thiết bị từ Mac.', true);
      return;
    }
    pairView(code);
    $('pair-button').disabled = true;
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
        pending = new CrewWire.Connection(code.endpoint, 'resume', paired);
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
      list = chat = session = undefined;
      listKey = '';
      showMode('list');
      const selected = code.update && storage('crew-open/' + paired.id);
      if (selected) openSession(selected);
      retry = 0;
    } catch {
      pairView(code);
      show(code.update ? 'Chưa cập nhật được địa chỉ. Hãy lấy liên kết cập nhật mới từ Mac.'
        : 'Chưa ghép được. Kiểm tra kết nối hoặc tạo mã thêm thiết bị trên Mac.', true);
    } finally {
      pending?.close();
      $('pair-button').disabled = false;
      if (mode !== 'pair') connect();
    }
  });

  function lost(candidate) {
    if (connection !== candidate) return;
    connection = null;
    online = false;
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

  async function connect() {
    if (connecting || !paired || mode === 'pair') return;
    const attempt = ++taskVersion;
    connecting = true;
    let candidate;
    try {
      candidate = new CrewWire.Connection(paired.endpoint, 'resume', paired);
      const reply = await candidate.ready;
      if (attempt !== taskVersion) { candidate.close(); return; }
      if (reply.ok !== true) throw Error();
      connection = candidate;
      candidate.socket.addEventListener('close', () => lost(candidate), {once: true});
      online = true;
      retry = 0;
      vapid = reply.vapid;
      show('Đã kết nối với Mac');
      controls();
      updatePush();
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
    const passive = ['list', 'chat', 'content', 'ping'].includes(action);
    if (!connection || !online || mutating || (passive && inFlight)) return null;
    if (!passive) { mutating = true; controls(); }
    const current = connection;
    if (inFlight) await inFlight.catch(() => {});
    if (connection !== current || !online) {
      if (!passive) {
        mutating = false;
        controls();
        const message = 'Mac đã mất kết nối trước khi nhận thao tác.';
        if (onRejected) onRejected(message); else toast(message);
      }
      return null;
    }
    try {
      inFlight = current.request(action, payload);
      const response = await inFlight;
      if (response.ok !== true) {
        if (onRejected) onRejected(response.error); else if (!passive) toast(response.error || 'Chưa thực hiện được.');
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
      inFlight = null;
      if (!passive) { mutating = false; schedule(60); }
      controls();
    }
  }

  async function refresh() {
    if (!online || mode === 'pair') return;
    if (inFlight || mutating) { schedule(160); return; }
    if (mode === 'list' || !list || iteration++ % 12 === 0) {
      const page = offset, query = $('search').value.trim();
      const value = await call('list', {offset: page, query});
      if (value && page === offset && query === $('search').value.trim()) {
        list = value;
        if (mode === 'list') renderList();
        controls();
      }
    }
    if (mode === 'chat' && session) {
      const target = session;
      const data = await call('chat', {session: target});
      if (data && session === target) renderChat(data);
    }
    schedule(document.hidden ? 12000 : mode === 'chat' ? (chat?.running ? 550 : 1200) : 1800);
  }

  function normalized(value) {
    return value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd');
  }

  function renderList() {
    const query = normalized($('search').value.trim());
    const key = JSON.stringify([list, query]);
    if (key === listKey) return;
    listKey = key;
    const projects = [];
    let waiting = 0;
    for (const project of list.projects) {
      const matching = new Set();
      let lineage = [];
      for (const row of project.rows) {
        waiting += row.waiting;
        lineage = lineage.slice(0, row.depth);
        lineage.push(row.id);
        if (!query || normalized(row.title + ' ' + project.name).includes(query)) {
          for (const id of lineage) matching.add(id);
        }
      }
      if (!matching.size) continue;
      const section = text('section', '', 'project');
      const header = document.createElement('header');
      header.append(text('h2', project.name));
      if (project.parent) header.append(text('p', project.parent, 'project-path'));
      section.append(header);
      const rows = text('div', '', 'project-list');
      for (const row of project.rows) {
        if (!matching.has(row.id)) continue;
        const entry = button('', () => openSession(row.id), 'session' + (row.depth ? ' child' : '') + (row.depth > 1 ? ' deep' : ''));
        entry.append(text('strong', row.title));
        const detail = text('span', '', 'project-detail');
        if (row.running) detail.append(text('span', 'Đang chạy', 'running'));
        if (row.waiting) detail.append(text('span', 'Chờ bạn ' + row.waiting, 'tag'));
        if (row.copy) detail.append(text('span', 'Bản sao'));
        if (row.pinned) detail.append(text('span', 'Đã ghim'));
        if (detail.childElementCount) entry.append(detail);
        rows.append(entry);
      }
      section.append(rows);
      projects.push(section);
    }
    ui.projects.replaceChildren(...(projects.length ? projects : [text('p', query ? 'Không tìm thấy phiên phù hợp.' : 'Chưa có phiên.', 'project')]));
    waiting = list.waiting ?? waiting;
    $('waiting').textContent = waiting ? 'Chờ bạn ' + waiting : '';
    $('previous-page').hidden = !list.previous;
    $('next-page').hidden = !list.more;
    $('accounts').replaceChildren(...(list.accounts.length ? list.accounts.map(accountCard) : [text('p', 'Chưa có tài khoản.')]));
  }
  $('search').addEventListener('input', () => {
    offset = 0;
    if (list) renderList();
    if (online) schedule(120);
  });
  $('previous-page').addEventListener('click', () => { offset = Math.max(0, offset - 100); schedule(0); });
  $('next-page').addEventListener('click', () => { offset += 100; schedule(0); });

  function accountCard(account) {
    const block = text('div', '', 'account');
    block.append(text('strong', account.name));
    if (!account.windows.length) block.append(text('p', 'Chưa có số liệu hạn mức', 'account-line'));
    for (const window of account.windows) {
      const line = text('p', '', 'account-line');
      line.append(text('span', window.label), text('span', 'Còn ' + window.remaining + '%'));
      const progress = document.createElement('progress');
      progress.max = 100;
      progress.value = 100 - window.remaining;
      progress.setAttribute('aria-label', window.label + ' đã dùng');
      block.append(line, progress);
    }
    return block;
  }

  function openSession(id) {
    session = id;
    storage('crew-open/' + paired?.id, id);
    ui.draft.value = storage(draftKey()) ?? '';
    grow();
    $('compose-status').textContent = '';
    $('chat-title').textContent = 'Hội thoại';
    $('chat-status').textContent = 'Đang tải…';
    previousRows = [];
    before = 0;
    chat = undefined;
    ui.timeline.replaceChildren();
    ui.pending.replaceChildren();
    $('older').hidden = true;
    showMode('chat');
    schedule(0);
  }

  function back() {
    pairing = null;
    storage('crew-open/' + paired?.id, null);
    session = chat = undefined;
    showMode('list');
    if (list) renderList();
    if (!online) connect(); else schedule(0);
  }

  $('back').addEventListener('click', back);
  $('show-pair').addEventListener('click', () => {
    const current = connection;
    connection = null;
    online = false;
    ++taskVersion;
    connecting = false;
    current?.close();
    pairView(null);
    show('Dán liên kết từ Mac để kết nối lại.');
    $('pair-link').focus();
  });

  function renderChat(data, older = false) {
    const bottom = ui.messages.scrollHeight - ui.messages.scrollTop - ui.messages.clientHeight < 85;
    const height = ui.messages.scrollHeight;
    if (!chat || older) before = data.before;
    if (!older && chat && data.total < chat.total) {
      previousRows = [];
      before = data.before;
    }
    if (older) {
      previousRows = [...data.items, ...previousRows];
      data = chat;
    } else {
      // Keep any older page already loaded, but use current data for cards and the live stream.
      if (chat) {
        const overlap = data.items.findIndex(item => item.id === chat.items[0]?.id);
        if (overlap === -1 && data.before > chat.before) {
          const added = chat.items.slice(0, Math.min(chat.items.length, data.before - chat.before));
          previousRows.push(...added.filter(item => !previousRows.some(row => row.id === item.id)));
        }
      }
      chat = data;
    }
    $('chat-title').textContent = data.title;
    $('chat-status').textContent = [
      data.running ? 'Đang chạy' : 'Đã dừng hoặc xong lượt',
      data.queued ? data.queued + ' tin đang chờ' : '',
      list?.accounts.find(account => account.id === data.account)?.name ?? ''
    ].filter(Boolean).join(' · ');
    const shell = new Map();
    for (const row of [...previousRows, ...data.items]) {
      if (!row.status && (row.approval || row.question) && !data.items.includes(row)) continue;
      shell.set(row.id, row);
    }
    const items = [...shell.values()];
    reconcile(ui.timeline, groups(items));
    reconcile(ui.pending, data.pending.filter(row => !shell.has(row.id)).map(row => [row]));
    $('older').hidden = before === 0;
    if (older) ui.messages.scrollTop += ui.messages.scrollHeight - height;
    else if (bottom) ui.messages.scrollTop = ui.messages.scrollHeight;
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
    if (row.approval) return approvalCard(row);
    if (row.question) return questionCard(row);
    const node = text('article', '', 'message ' + row.role);
    if (row.thinking) {
      const details = document.createElement('details');
      details.append(text('summary', row.seconds == null ? 'Đã suy nghĩ' : 'Đã suy nghĩ · ' + row.seconds + ' giây'));
      if (row.text) details.append(messageText(row));
      node.append(details);
    } else {
      if (row.speaker) node.append(text('span', row.speaker, 'message-label'));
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

  function approvalCard(row) {
    const card = text('article', '', 'request');
    const approval = row.approval;
    card.append(text('strong', approval.title), text('pre', approval.detail));
    if (approval.risks.length) card.append(text('p', approval.risks.join(' · '), 'project-detail'));
    if (approval.onMac && !row.status) card.append(text('p', 'Mở CREW trên Mac để cho phép yêu cầu này.', 'project-detail'));
    if (row.status || !approval.choices.length) {
      if (row.status) card.append(text('span', row.status, 'project-detail'));
      return card;
    }
    const reason = document.createElement('input');
    reason.placeholder = approval.phrase ? 'Gõ ' + approval.phrase + ' để xác nhận' : 'Lý do từ chối (tuỳ chọn)';
    reason.setAttribute('aria-label', reason.placeholder);
    card.append(reason);
    const options = text('div', '', 'choices');
    for (const option of approval.choices) {
      options.append(button(option.title, () => {
        const refuse = ['deny', 'decline', 'cancel'].includes(option.id);
        if (approval.phrase && !refuse && reason.value !== approval.phrase) {
          reason.focus();
          toast('Gõ ' + approval.phrase + ' để xác nhận.');
          return;
        }
        call('approve', {session, card: approval.id, choice: option.id, reason: refuse || approval.phrase ? reason.value : ''});
      }, ['deny', 'decline', 'cancel'].includes(option.id) ? '' : 'primary'));
    }
    card.append(options);
    return card;
  }

  function questionCard(row) {
    const card = text('article', '', 'request');
    const question = row.question;
    card.append(text('strong', question.title));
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
    const id = session;
    const data = await call('chat', {session: id, before});
    if (data && session === id) renderChat(data, true);
  });

  function grow() {
    const field = ui.draft;
    if (!field.style) return;
    field.style.height = 'auto';
    field.style.height = Math.min(field.scrollHeight, 160) + 'px';
  }
  ui.draft.addEventListener('input', () => { storage(draftKey(), ui.draft.value); grow(); controls(); });
  async function send(action) {
    if (!ui.draft.value.trim() || !session) return;
    const target = session, value = ui.draft.value, key = draftKey();
    $('compose-status').textContent = '';
    const result = await call(action, {session: target, text: value}, error => { $('compose-status').textContent = error; });
    if (result && session === target && ui.draft.value === value) {
      ui.draft.value = '';
      storage(key, null);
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
  $('resume').addEventListener('click', () => call('resume', {session}));
  $('discard').addEventListener('click', () => {
    const target = session;
    dialog('Bỏ qua tin dở?', 'Bỏ qua');
    $('options-fields').append(text('p', 'Tin dở sẽ được bỏ qua. Tin khác đang chờ có thể tiếp tục chạy.'));
    $('confirm-options').disabled = false;
    dialogAction = () => call('discard', {session: target, confirmed: true}, dialogError);
  });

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
    ui.dialog.showModal();
  }

  function chooseAccount(excluded) {
    return selectField('Tài khoản', (list?.accounts ?? []).filter(a => a.id !== excluded && (excluded == null || a.ready !== false)).map(account => {
      const remaining = account.windows.map(w => w.remaining);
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
  $('handoff').addEventListener('click', () => {
    const current = chat;
    dialog('Bàn giao', 'Bàn giao');
    const account = chooseAccount(current.account);
    $('confirm-options').disabled = !account.options.length;
    const confirm = document.createElement('input');
    if (current.confirmLinked) {
      confirm.type = 'checkbox';
      const label = text('label', '');
      label.append(confirm, text('span', 'Tôi hiểu ứng dụng hãng sẽ chỉ thấy lịch sử đến mốc hiện tại.'));
      $('options-fields').append(label);
    }
    dialogAction = () => call('handoff', {session: current.id, account: account.value, confirmLinked: confirm.checked}, dialogError);
  });
  $('quota').addEventListener('click', () => {
    dialog('Hạn mức tài khoản');
    const accounts = list?.accounts ?? [];
    $('options-fields').append(...(accounts.length ? accounts.map(accountCard) : [text('p', 'Chưa có tài khoản.')]));
    dialogAction = null;
  });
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

  async function updatePush() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
    try {
      await navigator.serviceWorker.register('./sw.js');
      pushRegistration = await navigator.serviceWorker.ready;
      pushSubscription = await pushRegistration.pushManager.getSubscription();
      $('push').hidden = false;
      $('push').textContent = pushSubscription ? 'Tắt thông báo' : 'Bật thông báo';
    } catch { /* Notification support is optional and separate from connection. */ }
  }
  $('push').addEventListener('click', async () => {
    if (!pushRegistration) return;
    try {
      if (pushSubscription) {
        if (!await call('push', {enabled: false})) return;
        await pushSubscription.unsubscribe();
      } else {
        const sub = await pushRegistration.pushManager.subscribe({userVisibleOnly: true, applicationServerKey: CrewWire.base64(vapid, 65)});
        if (!await call('push', {enabled: true, subscription: sub.toJSON()})) {
          await sub.unsubscribe();
        }
      }
      await updatePush();
    } catch { toast('Chưa bật được thông báo. Trên iPhone, mở CREW từ màn hình chính và cho phép thông báo.'); }
  });

  function wake() {
    if (mode === 'pair') return;
    if (online) schedule(0);
    else connect();
  }
  window.addEventListener('online', wake);
  window.addEventListener('pageshow', wake);
  window.addEventListener('hashchange', () => presentLink(takeLink()));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });

  async function start() {
    if (!window.isSecureContext || !crypto.subtle) {
      pairView();
      $('pair-button').disabled = true;
      show('Hãy mở liên kết CREW bằng HTTPS.', true);
      return;
    }
    $('install-tip').hidden = !/iPhone|iPad/.test(navigator.userAgent)
      || navigator.standalone || matchMedia('(display-mode: standalone)').matches;
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
    try { paired = await CrewWire.credentials(); }
    catch { show('Trình duyệt chưa cho phép lưu thiết bị đã ghép.', true); }
    if (presentLink(initialLink)) return;
    if (paired) {
      showMode('list');
      const selected = storage('crew-open/' + paired.id);
      if (selected) openSession(selected);
      connect();
    } else {
      pairView();
      show('Chưa kết nối');
    }
  }
  start();
})();
