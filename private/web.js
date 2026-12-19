    const $ = (id) => document.getElementById(id);
    const touchQuery = window.matchMedia('(pointer: coarse)');
    const smallQuery = window.matchMedia('(max-width: 720px)');
    const STATUS_COLORS = { connected: '#e5e5e5', connecting: '#f5d943', reconnecting: '#f5d943' };
    const SIGNAL_MAX = 40;
    const CPU_MAX = 30;

    let currentPath = '.';
    let term, fitAddon, ws, termReconnectTimer, fitFrame;
    let lastTermError = '';
    let activeTerminalSessionId = '';
    let terminalSessionChoices = [];
    let vncClient = null;
    let noVncModulePromise = null;

    const NEW_HOST = '__new__';
    let sshHosts = [];
    let activeHostId = localStorage.getItem('vyssh_active_host') || '';
    let editingHostId = '';
    let hostMenuOpen = false;
    let hostActionBusy = false;

    const HOST_SCOPED_PREFIXES = [
      '/ssh/status', '/ssh/reconnect', '/ssh/disconnect',
      '/api/files', '/api/ports', '/api/system', '/api/vnc',
      '/api/terminal', '/api/settings', '/api/runtime'
    ];

    function isHostScoped(url) {
      return HOST_SCOPED_PREFIXES.some((prefix) => String(url).startsWith(prefix));
    }

    function withHost(url, hostId = activeHostId) {
      if (!hostId || !isHostScoped(url) || String(url).includes('hostId=')) return url;
      const separator = String(url).includes('?') ? '&' : '?';
      return `${url}${separator}hostId=${encodeURIComponent(hostId)}`;
    }

    function currentEditingHostId() {
      if (editingHostId === NEW_HOST) return NEW_HOST;
      if (editingHostId && sshHosts.some((host) => host.id === editingHostId)) return editingHostId;
      if (activeHostId && sshHosts.some((host) => host.id === activeHostId)) return activeHostId;
      return sshHosts.length ? sshHosts[0].id : NEW_HOST;
    }

    function terminalSessionStoreKey() {
      return 'vyssh_terminal_session' + (activeHostId ? '_' + activeHostId : '');
    }

    function filePathStoreKey(hostId = activeHostId) {
      return 'vyssh_files_path' + (hostId ? '_' + hostId : '');
    }

    function readStoredFilePath(hostId = activeHostId) {
      try {
        const saved = localStorage.getItem(filePathStoreKey(hostId));
        return typeof saved === 'string' && saved.trim() ? saved : '.';
      } catch (_) {
        return '.';
      }
    }

    function persistFilePath(path, hostId = activeHostId) {
      try {
        localStorage.setItem(filePathStoreKey(hostId), path || '.');
      } catch (_) {}
    }

    activeTerminalSessionId = localStorage.getItem(terminalSessionStoreKey()) || '';
    currentPath = readStoredFilePath(activeHostId);

    function esc(value) {
      return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function notify(options) {
      return Swal.fire({ background: '#19191e', color: '#f4f4f6', confirmButtonColor: '#b8b8b8', ...options });
    }

    function isSshNotConnected(value) {
      return /ssh\s+(?:is\s+)?not\s+connected/i.test(String(value || ''));
    }

    function notifyError(title, text) {
      if (isSshNotConnected(`${title || ''} ${text || ''}`)) {
        return notify({
          icon: 'info',
          title: 'SSH not connected',
          text: 'Connect SSH in Settings first.'
        });
      }
      return notify({ icon: 'error', title, text });
    }

    async function requestJson(url, options, hostOverride) {
      const opts = options || {};
      const hostId = hostOverride === undefined ? activeHostId : hostOverride;

      url = withHost(url, hostId);
      if (hostId && opts.body && typeof opts.body === 'string' && opts.body.trim().startsWith('{')) {
        try {
          const parsed = JSON.parse(opts.body);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.hostId === undefined && isHostScoped(url)) {
            parsed.hostId = hostId;
            opts.body = JSON.stringify(parsed);
          }
        } catch (_) {}
      }
      opts.headers = opts.headers || {};
      const res = await fetch(url, opts);
      const contentType = res.headers.get('content-type') || '';
      if (!/application\/(?:[a-z0-9.-]+\+)?json\b/i.test(contentType)) {
        if (res.status === 404) {
          throw new Error('Endpoint not found (404) · the server is still running old code. Restart the Node/server process, then reload the page.');
        }
        const responseType = /text\/html/i.test(contentType) ? 'an HTML page' : 'a non-JSON response';
        throw new Error(`The server returned ${responseType} for an API request (HTTP ${res.status}). Check the server URL, then update or restart the app.`);
      }
      return res.json();
    }

    function jsonPost(body) {
      return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
    }

    function setBusy(button, busy, label) {
      if (busy) {
        button.dataset.html = button.innerHTML;
        button.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${label}`;
      } else if (button.dataset.html) {
        button.innerHTML = button.dataset.html;
      }
      button.disabled = busy;
    }

    document.querySelectorAll('.tab').forEach((button) => {
      button.onclick = () => {
        const tab = button.dataset.tab;
        if (!$('panel-' + tab)) { window.location.href = '/' + tab; return; }
        switchTab(tab);
      };
    });

    const signalHistory = Array.from({ length: SIGNAL_MAX }, () => 0.08);
    const cpuHistory = Array.from({ length: CPU_MAX }, () => 0);
    const uptimeHistory = [];

    function formatUptime(seconds) {
      const total = Math.max(0, Math.floor(Number(seconds) || 0));
      const days = Math.floor(total / 86400);
      const hours = Math.floor((total % 86400) / 3600);
      const minutes = Math.floor((total % 3600) / 60);
      if (days > 0) return `${days}d ${hours}h`;
      if (hours > 0) return `${hours}h ${minutes}m`;
      return `${minutes}m`;
    }

    function drawUnifiedLineChart(canvasId, values, options = {}) {
      const canvas = $(canvasId);
      if (!canvas) return;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width < 10 || height < 10) return;
      const dpr = window.devicePixelRatio || 1;
      const pixelWidth = Math.round(width * dpr);
      const pixelHeight = Math.round(height * dpr);
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.strokeStyle = 'rgba(255,255,255,.05)';
      ctx.lineWidth = 1;
      for (let i = 1; i < 4; i++) {
        const y = (height / 4) * i;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }
      if (!values.length) return;
      const padX = 14;
      const padY = 18;
      const minValue = options.minValue ?? Math.min(...values);
      const maxValue = options.maxValue ?? Math.max(...values, minValue + 1);
      const points = values.map((value, i) => ({
        x: padX + (i / Math.max(1, values.length - 1)) * (width - padX * 2),
        y: padY + (1 - ((value - minValue) / Math.max(1, maxValue - minValue))) * (height - padY * 2)
      }));
      const gradient = ctx.createLinearGradient(0, 0, 0, height);
      gradient.addColorStop(0, options.fillColor || 'rgba(229,229,229,.24)');
      gradient.addColorStop(1, 'rgba(229,229,229,0)');
      ctx.beginPath();
      ctx.moveTo(points[0].x, height - padY);
      points.forEach((point) => ctx.lineTo(point.x, point.y));
      ctx.lineTo(points[points.length - 1].x, height - padY);
      ctx.closePath();
      ctx.fillStyle = gradient;
      ctx.fill();
      ctx.beginPath();
      points.forEach((point, i) => (i ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y)));
      ctx.strokeStyle = options.lineColor || '#e5e5e5';
      ctx.lineWidth = 2.2;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
      const last = points[points.length - 1];
      ctx.beginPath();
      ctx.arc(last.x, last.y, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = options.lineColor || '#e5e5e5';
      ctx.fill();
    }

    function drawChart(canvasId, values) {
      if (canvasId === 'cpuChart') {
        drawUnifiedLineChart(canvasId, values, { minValue: 0, maxValue: 1, lineColor: '#e5e5e5', fillColor: 'rgba(229,229,229,.24)' });
      } else {
        drawUnifiedLineChart(canvasId, values, { minValue: 0, maxValue: 1, lineColor: '#f4f4f6', fillColor: 'rgba(244,244,246,.22)' });
      }
    }

    function drawUptimeChart(canvasId, values) {
      drawUnifiedLineChart(canvasId, values, { lineColor: '#d9d9df', fillColor: 'rgba(217,217,223,.22)' });
    }

    const chartObserver = new ResizeObserver(() => {
      drawChart('signalChart', signalHistory);
      drawChart('cpuChart', cpuHistory);
      drawUptimeChart('uptimeChart', uptimeHistory);
    });
    chartObserver.observe($('signalChart'));
    chartObserver.observe($('cpuChart'));
    chartObserver.observe($('uptimeChart'));

    function pushValue(history, value, max) {
      history.push(value);
      if (history.length > max) history.shift();
    }

    function pushSignal(status, serverHistory) {
      const pending = status === 'connecting' || status === 'reconnecting';

      if (Array.isArray(serverHistory) && serverHistory.length) {
        signalHistory.splice(0, signalHistory.length, ...serverHistory.slice(-SIGNAL_MAX));
      } else {
        pushValue(signalHistory, status === 'connected' ? 1 : pending ? 0.5 : 0.08, SIGNAL_MAX);
      }
      drawChart('signalChart', signalHistory);
      $('signalLabel').textContent = status === 'connected' ? 'Connection stable' : pending ? 'Connecting...' : 'Disconnected';
      $('signalValue').textContent = status.toUpperCase();
      $('signalValue').style.color = STATUS_COLORS[status] || '#fa4384';
    }

    function setStatusUi(data) {
      const status = data.status || 'disconnected';
      const color = STATUS_COLORS[status] || '#fa4384';

      pushSignal(status, data.history && data.history.signal);

      $('heroStatus').textContent = '';
      $('heroDot').style.color = color;
      const sideDot = $('sideDot');
      sideDot.style.background = color;
      sideDot.style.boxShadow = `0 0 0 4px ${color}22`;
      sideDot.title = status;

      $('settingsDot').style.color = color;
      $('settingsConnText').textContent = '';
      const badge = $('settingsBadge');
      if (badge) badge.className = 'badge ' + status;
      const badgeText = $('settingsBadgeText');
      if (badgeText) badgeText.textContent = status;
      refreshHostUi(data);
    }

    async function loadStatus() {
      try {
        setStatusUi(await requestJson('/ssh/status'));
      } catch (_) {}
    }

    let hostSwitching = false;

    function hostDotColor(status) {
      if (status === 'connected') return '#4ade80';
      if (status === 'connecting' || status === 'reconnecting') return '#f59e0b';
      return '#fa4384';
    }

    function hostById(id) {
      return sshHosts.find((host) => host.id === id) || null;
    }

    function hostTitle(host) {
      return host.label || host.SSH_HOST || 'SSH host';
    }

    function hostAddress(host) {
      const port = Number(host.SSH_PORT) || 22;
      return `${host.SSH_HOST || '-'}${port !== 22 ? ':' + port : ''}`;
    }

    function pickFromList({ title, options, current, emptyText }) {
      if (!options || !options.length) {
        return notifyError(title, emptyText || 'No SSH host yet.').then(() => null);
      }
      let picked = options.some((option) => option.value === current) ? current : '';
      const list = options.map((option) => `
        <button type="button" class="host-pick-option${option.value === picked ? ' active' : ''}" data-value="${esc(option.value)}">
          <span>${esc(option.label)}</span>${option.value === picked ? '<i class="fa-solid fa-check"></i>' : ''}
        </button>`).join('');
      return Swal.fire({
        title,
        html: `<div class="host-pick-list">${list}</div>`,
        background: '#19191e',
        color: '#f4f4f6',
        confirmButtonColor: '#b8b8b8',
        customClass: { popup: 'host-pick-popup' },
        confirmButtonText: 'Select',
        showCancelButton: true,
        cancelButtonText: 'Cancel',
        preConfirm: () => {
          if (!picked) {
            Swal.showValidationMessage('Pilih salah satu host');
            return false;
          }
          return picked;
        },
        didOpen: () => {
          Swal.getPopup().querySelectorAll('.host-pick-option').forEach((button) => {
            button.addEventListener('click', () => {
              picked = button.dataset.value;
              Swal.clickConfirm();
            });
          });
        }
      }).then((result) => (result && result.isConfirmed ? result.value : null));
    }

    function refreshHostUi(data) {
      if (!data || !Array.isArray(data.hosts)) return;
      sshHosts = data.hosts;
      const serverActive = data.hostId || (sshHosts.find((host) => host.active) || {}).id || '';
      if (!sshHosts.length) {
        activeHostId = '';
        localStorage.removeItem('vyssh_active_host');
      } else if (serverActive && serverActive !== activeHostId && !hostSwitching) {
        activeHostId = serverActive;
        localStorage.setItem('vyssh_active_host', activeHostId);
        syncFilesForActiveHost();
        if ($('panel-files').classList.contains('active')) loadFiles(currentPath);
      }
      renderHostMenu();
      renderHostProfileSelect();

      renderPortHostSelect();
      const settingsPanel = $('panel-settings');
      if (settingsPanel && settingsPanel.classList.contains('active')) renderHostHint();
    }

    function buildHostMenuRows() {
      if (!sshHosts.length) return '<div class="host-menu-empty">No SSH host yet. Add your first server.</div>';
      return sshHosts.map((host) => {
        const status = host.status || 'disconnected';
        const isActive = host.id === activeHostId;
        const busy = hostActionBusy ? ' disabled' : '';
        return `<div class="host-row${isActive ? ' active' : ''}" data-host="${esc(host.id)}" role="option" aria-selected="${isActive}" title="${esc(hostAddress(host))} · ${esc(status)}">
          <span class="host-row-dot" style="background:${hostDotColor(status)}"></span>
          <span class="host-row-copy"><strong>${esc(hostTitle(host))}</strong></span>
          ${isActive ? '<i aria-hidden="true" class="fa-solid fa-check host-row-check"></i>' : ''}
          <span class="host-row-actions">
            <button class="host-row-btn" data-act="toggle" title="${status === 'connected' ? 'Disconnect' : 'Connect'}"${busy}><i class="fa-solid ${status === 'connected' ? 'fa-plug-circle-xmark' : 'fa-plug'}"></i></button>
            <button class="host-row-btn" data-act="edit" title="Edit host"${busy}><i class="fa-solid fa-pen"></i></button>
            <button class="host-row-btn host-row-danger" data-act="delete" title="Delete host"${busy}><i class="fa-solid fa-trash"></i></button>
          </span>
        </div>`;
      }).join('');
    }

    function refreshHostSwitchPopup() {
      const list = document.querySelector('.host-switch-list');
      if (list) list.innerHTML = buildHostMenuRows();
    }

    function renderHostMenu() {
      const active = hostById(activeHostId) || sshHosts.find((host) => host.active) || sshHosts[0] || null;
      const label = $('hostSwitchLabel');
      const sub = $('hostSwitchSub');
      const dot = $('hostSwitchDot');
      if (!label || !sub || !dot) return;
      if (!active) {
        label.textContent = 'No host';
        sub.textContent = 'Add a server';
        dot.style.background = '#fa4384';
      } else {
        const status = active.status || 'disconnected';
        label.textContent = hostTitle(active);
        sub.textContent = status === 'connected' ? hostAddress(active) : status;
        dot.style.background = hostDotColor(status);
      }
      refreshHostSwitchPopup();
    }

    function renderHostPickTrigger(selectId) {
      const select = $(selectId);
      if (!select) return;
      const current = select.value || (selectId === 'setHostProfile' ? currentEditingHostId() : '');
      const hostOptions = sshHosts.map((host) => ({
        value: host.id,
        label: hostTitle(host)
      }));
      const isNewProfile = selectId === 'setHostProfile' && current === NEW_HOST;
      const wanted = hostOptions.some((h) => h.value === current)
        ? current
        : (!isNewProfile && sshHosts.length ? sshHosts[0].id : '');
      const labelText = wanted ? hostById(wanted) ? hostTitle(hostById(wanted)) : 'Select host' : 'No host yet';
      select.value = wanted;
      const label = select.querySelector('.host-pick-value') || select.nextElementSibling?.querySelector('.host-pick-value');
      if (label) label.textContent = labelText;

      select.dataset.pickOptions = JSON.stringify(hostOptions);
    }

    function renderHostProfileSelect() {
      const profile = $('setHostProfile');
      if (!profile) return;
      const editing = currentEditingHostId();
      profile.value = editing === NEW_HOST ? '' : editing;
      renderHostPickTrigger('setHostProfile');
    }

    function renderHostHint() {
      const hint = $('setHostHint');
      const text = $('setHostHintText');
      if (!hint || !text) return;
      const editing = currentEditingHostId();
      if (editing === NEW_HOST) {
        hint.hidden = true;
        return;
      }
      const host = hostById(editing);
      hint.hidden = false;
      const status = host ? (host.status || 'disconnected') : 'disconnected';
      const dot = hint.querySelector('.dot-status');
      if (dot) dot.className = 'dot-status ' + status;
      text.textContent = host
        ? `${hostTitle(host)} · ${hostAddress(host)} · ${status}${host.id === activeHostId ? ' · active' : ''}`
        : 'Host not found';
    }

    async function runHostAction(id, action, button) {
      if (hostActionBusy) return;
      hostActionBusy = true;
      if (button) button.disabled = true;
      try {
        const data = await requestJson(`/api/hosts/${encodeURIComponent(id)}/${action}`, { method: 'POST' });
        if (!data.ok) throw new Error(data.message || `Failed to ${action} host`);
        refreshHostUi(data);
        if (data.status) setStatusUi({ ...data.status, hosts: data.hosts, hostId: id });
        if (action === 'connect' && id === activeHostId) await connectTerminal(true).catch(() => {});
        await notify({ icon: data.ok ? 'success' : 'info', title: '', text: data.message || 'Done', timer: 1400, showConfirmButton: false });
      } catch (e) {
        await notifyError('Host action failed', e.message);
      } finally {
        hostActionBusy = false;
        if (button) button.disabled = false;
        renderHostMenu();
        const settingsPanel = $('panel-settings');
        if (settingsPanel && settingsPanel.classList.contains('active')) renderHostHint();
      }
    }

    async function toggleHostConnection(id, button) {
      const host = hostById(id);
      if (!host) return;
      const status = host.status || 'disconnected';
      await runHostAction(id, status === 'connected' ? 'disconnect' : 'connect', button);
    }

    async function activateHost(id) {
      if (!id || id === activeHostId) { closeHostMenu(); return; }
      hostSwitching = true;
      const previous = activeHostId;
      activeHostId = id;
      localStorage.setItem('vyssh_active_host', activeHostId);
      try {
        const data = await requestJson(`/api/hosts/${encodeURIComponent(id)}/activate`, { method: 'POST' });
        if (!data.ok) throw new Error(data.message || 'Failed to switch host');
        refreshHostUi(data);
        await onHostSwitched();
      } catch (e) {
        activeHostId = previous;
        localStorage.setItem('vyssh_active_host', activeHostId);
        await notifyError('Failed to switch host', e.message);
      } finally {
        hostSwitching = false;
        closeHostMenu();
        renderHostMenu();
      }
    }

    async function onHostSwitched() {

      activeTerminalSessionId = localStorage.getItem(terminalSessionStoreKey()) || '';
      terminalSessionChoices = [];
      lastTermError = '';
      lastRuntimeLogs = '';
      latestRuntimeState = { running: false };
      try { term?.reset(); } catch (_) {}
      renderHostMenu();
      syncFilesForActiveHost();
      await connectTerminal(true).catch(() => {});
      if ($('panel-files').classList.contains('active')) await loadFiles(currentPath);
      await loadRuntimeStatus().catch(() => {});
      loadSystem();
      if ($('panel-ports').classList.contains('active')) loadPorts();
      if ($('panel-settings').classList.contains('active')) await loadSettings();
      loadStatus();
    }

    async function removeHost(id) {
      const host = hostById(id);
      if (!host) return;
      const wasActive = id === activeHostId;
      const result = await notify({
        icon: 'warning',
        title: `Delete ${hostTitle(host)}?`,
        text: 'Its SSH connection and terminal sessions on this server will be stopped. Other hosts keep running.',
        showCancelButton: true,
        confirmButtonText: 'Delete host',
        cancelButtonText: 'Cancel',
        confirmButtonColor: '#e11d48'
      });
      if (!result.isConfirmed) return;
      hostActionBusy = true;
      try {
        const data = await requestJson(`/api/hosts/${encodeURIComponent(id)}`, { method: 'DELETE' });
        if (!data.ok) throw new Error(data.message || 'Failed to delete host');
        try { localStorage.removeItem(filePathStoreKey(id)); } catch (_) {}
        refreshHostUi(data);
        if (wasActive) await onHostSwitched();
        else {
          renderHostMenu();
          if ($('panel-settings').classList.contains('active')) renderHostHint();
        }
        await notify({ icon: 'success', title: 'Host removed', text: data.message || '', timer: 1400, showConfirmButton: false });
      } catch (e) {
        await notifyError('Failed to delete host', e.message);
      } finally {
        hostActionBusy = false;
      }
    }

    function closeHostMenu() {
      if (!hostMenuOpen) return;
      hostMenuOpen = false;
      $('hostSwitchBtn')?.setAttribute('aria-expanded', 'false');
      const popup = Swal.isVisible() ? Swal.getPopup() : null;
      if (popup?.classList.contains('host-switch-popup')) Swal.close();
    }

    function showHostSwitchPopup() {
      if (hostMenuOpen || hostActionBusy) return;
      hostMenuOpen = true;
      $('hostSwitchBtn')?.setAttribute('aria-expanded', 'true');
      Swal.fire({
        title: 'SSH hosts',
        html: `<div class="host-switch-head"><span>${sshHosts.length} profile${sshHosts.length === 1 ? '' : 's'}</span><span>Tap a host to switch</span></div>
<div class="host-pick-list host-switch-list">${buildHostMenuRows()}</div>
<button type="button" class="host-switch-add" id="hostSwitchAdd"><i class="fa-solid fa-plus"></i> Add SSH host</button>`,
        background: '#19191e',
        color: '#f4f4f6',
        showConfirmButton: false,
        showCancelButton: false,
        customClass: { popup: 'host-pick-popup host-switch-popup' },
        didOpen: () => {
          Swal.getPopup().addEventListener('click', (event) => {
            const add = event.target.closest('#hostSwitchAdd');
            if (add) {
              closeHostMenu();
              setTimeout(startAddHost, 170);
              return;
            }
            const row = event.target.closest('.host-row');
            if (!row) return;
            const id = row.dataset.host;
            const button = event.target.closest('[data-act]');
            const act = button?.dataset.act;
            closeHostMenu();
            if (!act) {
              activateHost(id);
              return;
            }
            setTimeout(() => {
              if (act === 'toggle') toggleHostConnection(id, button);
              else if (act === 'edit') startEditHost(id);
              else if (act === 'delete') removeHost(id);
            }, 170);
          });
        },
        didClose: () => {
          hostMenuOpen = false;
          $('hostSwitchBtn')?.setAttribute('aria-expanded', 'false');
        }
      });
    }

    function startAddHost() {
      closeHostMenu();
      showHostFormSweetAlert(null);
    }

    function startEditHost(id) {
      closeHostMenu();
      showHostFormSweetAlert(hostById(id));
    }

    async function showHostFormSweetAlert(host) {
      const isNew = !host;
      const noAuth = isNew ? false : String(host.SSH_NO_AUTH).toLowerCase() === 'true';

      const { value, dismiss } = await Swal.fire({
        title: isNew ? 'Add SSH Host' : 'Edit SSH Host',
        html: `
          <div class="host-form">
            <div class="host-form-field">
              <div class="host-form-field-head"><label class="host-form-label" for="swalHostLabel">Label</label><span class="host-form-range">Optional</span></div>
              <input id="swalHostLabel" class="host-form-input" type="text" placeholder="My VPS · production" value="${esc(host?.label || '')}">
            </div>
            <div class="host-form-field">
              <div class="host-form-field-head"><label class="host-form-label" for="swalHostAddr">Host</label><span class="host-form-range">Required</span></div>
              <input id="swalHostAddr" class="host-form-input" type="text" placeholder="hostname or IP" value="${esc(host?.SSH_HOST || '')}">
            </div>
            <div class="host-form-row">
              <div class="host-form-field">
                <div class="host-form-field-head"><label class="host-form-label" for="swalHostPort">Port</label></div>
                <input id="swalHostPort" class="host-form-input" type="number" min="1" max="65535" inputmode="numeric" placeholder="22" value="${esc(String(host?.SSH_PORT || '22'))}">
              </div>
              <div class="host-form-field">
                <div class="host-form-field-head"><label class="host-form-label" for="swalHostUser">Username / Token</label><span class="host-form-range">Required</span></div>
                <input id="swalHostUser" class="host-form-input" type="text" placeholder="username or token" value="${esc(host?.SSH_USERNAME || '')}">
              </div>
            </div>
            <div class="host-form-field">
              <div class="host-form-field-head"><label class="host-form-label" for="swalHostPass">Password</label><span class="host-form-range">Optional</span></div>
              <input id="swalHostPass" class="host-form-input" type="password" placeholder="your password" value="${esc(host?.SSH_PASSWORD || '')}">
            </div>
            <div class="host-form-field">
              <div class="host-form-field-head"><label class="host-form-label" for="swalHostKey">Private Key Path</label><span class="host-form-range">Optional</span></div>
              <input id="swalHostKey" class="host-form-input" type="text" placeholder="/root/.ssh/id_rsa" value="${esc(host?.SSH_PRIVATE_KEY_PATH || '')}">
            </div>
            <label class="host-form-check">
              <input id="swalHostNoAuth" type="checkbox" ${noAuth ? 'checked' : ''}>
              <span><strong>No Auth</strong><small>Use this when the service accepts a token as the username.</small></span>
            </label>
          </div>`,
        background: '#19191e',
        color: '#f4f4f6',
        confirmButtonColor: '#b8b8b8',
        customClass: {
          popup: 'host-form-popup',
          title: 'host-form-swal-title',
          htmlContainer: 'host-form-swal-html',
          actions: 'host-form-swal-actions'
        },
        confirmButtonText: isNew ? 'Add Host' : 'Save',
        showCancelButton: true,
        cancelButtonText: 'Cancel',
        allowOutsideClick: false,
        didOpen: () => {
          const noAuthEl = document.getElementById('swalHostNoAuth');
          const passEl = document.getElementById('swalHostPass');
          const keyEl = document.getElementById('swalHostKey');
          const sync = () => {
            const checked = noAuthEl.checked;
            passEl.disabled = checked;
            keyEl.disabled = checked;
          };
          noAuthEl.addEventListener('change', sync);
          sync();
        },
        preConfirm: () => {
          const label = document.getElementById('swalHostLabel').value.trim();
          const addr = document.getElementById('swalHostAddr').value.trim();
          const port = Number(document.getElementById('swalHostPort').value);
          const user = document.getElementById('swalHostUser').value.trim();
          const pass = document.getElementById('swalHostPass').value;
          const key = document.getElementById('swalHostKey').value.trim();
          const na = document.getElementById('swalHostNoAuth').checked;
          if (!addr) { Swal.showValidationMessage('Host wajib diisi'); return false; }
          if (!user) { Swal.showValidationMessage('Username / token wajib diisi'); return false; }
          if (!Number.isInteger(port) || port < 1 || port > 65535) {
            Swal.showValidationMessage('Port harus antara 1 dan 65535');
            return false;
          }
          return {
            label,
            SSH_HOST: addr,
            SSH_PORT: port,
            SSH_USERNAME: user,
            SSH_PASSWORD: pass,
            SSH_PRIVATE_KEY_PATH: key,
            SSH_NO_AUTH: na ? 'true' : 'false'
          };
        }
      });
      if (dismiss || !value) return;

      Swal.fire({
        title: isNew ? 'Menambahkan host…' : 'Menyimpan host…',
        showConfirmButton: false,
        showCancelButton: false,
        allowOutsideClick: false,
        allowEscapeKey: false,
        background: '#19191e',
        color: '#f4f4f6',
        didOpen: () => { try { Swal.showLoading(); } catch (_) {} }
      });

      try {
        let data;
        if (isNew) {
          data = await requestJson('/api/hosts', jsonPost({ ...value, connect: true }));
          if (!data.ok) throw new Error(data.message || 'Failed to add host');
          if (data.host && data.host.id) editingHostId = data.host.id;
          if (!activeHostId && data.activeHostId) {
            activeHostId = data.activeHostId;
            localStorage.setItem('vyssh_active_host', activeHostId);
          }
        } else {
          editingHostId = host.id;
          data = await requestJson(`/api/hosts/${encodeURIComponent(host.id)}`, jsonPost({ ...value, connect: true }));
          if (!data.ok) throw new Error(data.message || 'Failed to save host');
        }
        refreshHostUi(data);
        if (data.status) setStatusUi({ ...data.status, hosts: data.hosts, hostId: data.hostId || activeHostId });

        if ($('panel-settings').classList.contains('active')) {
          renderHostProfileSelect();
          renderHostHint();
          fillHostForm(hostById(editingHostId) || null);
        }
        await notify({
          icon: 'success',
          title: isNew ? 'Host added' : 'Host saved',
          text: data.message || (isNew ? 'Host added, connecting...' : 'Host saved.'),
          timer: 1800,
          showConfirmButton: false
        });
      } catch (e) {
        await notifyError(isNew ? 'Failed to add host' : 'Failed to save host', e.message);
      } finally {
        try { Swal.close(); } catch (_) {}
      }
    }

    function fillHostForm(host) {
      const isNew = !host;
      $('setHostLabel').value = isNew ? '' : (host.label || '');
      $('setHost').value = isNew ? '' : (host.SSH_HOST || '');
      $('setPort').value = isNew ? '22' : (host.SSH_PORT || '22');
      $('setUser').value = isNew ? '' : (host.SSH_USERNAME || '');
      $('setPass').value = isNew ? '' : (host.SSH_PASSWORD || '');
      $('setKeyPath').value = isNew ? '' : (host.SSH_PRIVATE_KEY_PATH || '');
      $('setNoAuth').checked = isNew ? false : String(host.SSH_NO_AUTH).toLowerCase() === 'true';
      $('sshServerTitle').textContent = isNew ? 'New SSH host' : 'SSH Server';
      syncNoAuthUi();
    }

    $('hostSwitchBtn')?.addEventListener('click', showHostSwitchPopup);
    $('setNewHostBtn')?.addEventListener('click', () => startAddHost());
    $('setHostProfile')?.addEventListener('click', async () => {
      const optionsRaw = $('setHostProfile').dataset.pickOptions;
      const options = optionsRaw ? JSON.parse(optionsRaw) : sshHosts.map((host) => ({ value: host.id, label: hostTitle(host) }));
      const current = $('setHostProfile').value || '';
      const picked = await pickFromList({
        title: 'Select SSH Host profile',
        options,
        current,
        emptyText: 'Add an SSH host before selecting a profile.'
      });
      if (!picked) return;
      editingHostId = picked;
      fillHostForm(hostById(editingHostId));
      renderHostProfileSelect();
      renderHostHint();
    });

    async function loadSystem() {
      try {
        const data = await requestJson('/api/system');
        if (!data.ok) throw new Error(data.message || 'Failed');
        $('sysPlatform').textContent = data.platform?.pretty || '-';

        const sysIp = data.ip || data.host?.ip || data.host?.publicIp || (data.host?.ips || [])[0] || '-';
        if ($('sysHost')) $('sysHost').textContent = sysIp;
        const uptimeSeconds = Number(data.uptime?.seconds);
        const uptimeText = data.uptime?.text || (Number.isFinite(uptimeSeconds) ? formatUptime(uptimeSeconds) : '-');
        $('sysUptime').textContent = uptimeText;
        if (Number.isFinite(uptimeSeconds) && uptimeSeconds >= 0) {
          const serverUptime = data.history && data.history.uptime;
          if (Array.isArray(serverUptime) && serverUptime.length) {
            uptimeHistory.splice(0, uptimeHistory.length, ...serverUptime.slice(-30));
          } else {
            pushValue(uptimeHistory, uptimeSeconds, 30);
          }
          drawUptimeChart('uptimeChart', uptimeHistory);
          $('uptimeValue').textContent = formatUptime(uptimeSeconds);
          $('uptimeModel').textContent = uptimeText;
        } else {
          $('uptimeValue').textContent = '-';
          $('uptimeModel').textContent = 'Uptime unavailable';
        }

        const cpu = data.cpu || {};
        const gpu = (data.gpus || [])[0];
        const gpuName = gpu ? (typeof gpu === 'string' ? gpu : gpu.name) : '';
        const hasUsage = cpu.usagePercent != null;
        const usage = hasUsage ? Math.round(cpu.usagePercent) : 0;
        $('procTitle').textContent = !cpu.model && gpuName ? 'GPU' : 'CPU';

        const serverCpu = data.history && data.history.cpu;
        if (Array.isArray(serverCpu) && serverCpu.length) {
          cpuHistory.splice(0, cpuHistory.length, ...serverCpu.slice(-CPU_MAX));
        } else {
          pushValue(cpuHistory, Math.max(0, Math.min(100, Number(usage) || 0)) / 100, CPU_MAX);
        }
        drawChart('cpuChart', cpuHistory);
        $('cpuUsageText').textContent = hasUsage ? usage + '%' : '-';
        $('cpuModel').textContent = [cpu.model || gpuName || 'Processor', cpu.cores ? cpu.cores + ' cores' : ''].filter(Boolean).join(' • ');
        $('cpuModel').title = $('cpuModel').textContent;

        const memory = data.memory;
        $('ramUsage').textContent = memory ? memory.usedPercent + '%' : '-';
        $('ramTotal').textContent = memory ? memory.totalMB + ' MB' : '';
        $('ramBar').style.width = memory ? Math.min(100, memory.usedPercent) + '%' : '0%';
        $('ramDetail').textContent = memory ? `${memory.usedMB} / ${memory.totalMB} MB` : 'RAM not detected';

        const disks = data.disks || [];
        const root = disks.find((disk) => disk.target === '/') || disks[0];
        $('diskUsage').textContent = root ? root.percent + '%' : '-';
        $('diskTotal').textContent = root ? root.size || '' : '';
        $('diskBar').style.width = root ? Math.min(100, root.percent) + '%' : '0%';
        $('diskDetail').innerHTML = root
          ? `<div class="disk-row disk-row-root"><span>${esc(root.used)}/${esc(root.size)} (${esc(root.percent)}%)</span></div>`
          : 'Disk not detected';
      } catch (_) {}
    }

    let geoMap = null;
    let geoMapLayer = null;
    let geoLastData = null;
    let geoMapHasFit = false;
    let geoDashBusy = false;
    let geoRouteAnimations = [];
    let geoRouteParticles = [];
    let geoRouteFrame = 0;
    let geoRouteLastFrame = 0;
    let geoRouteStartTime = 0;
    let geoMapSignature = '';

    function geoDashMapSignature(data) {
      const origin = data.origin || {};
      const hosts = Array.isArray(data.hosts) ? data.hosts : [];
      return JSON.stringify([
        origin.publicIp || origin.ip || '',
        (origin.localIps || []).join(','),
        hosts.map((host) => [
          host.id,
          host.status,
          host.label || '',
          host.ip || '',
          host.location ? `${host.location.latitude},${host.location.longitude}` : '',
          (host.accesses || []).map((access) =>
            `${access.user}|${access.source}|${access.since || ''}|${access.location ? `${access.location.latitude},${access.location.longitude}` : ''}`
          ).join(';')
        ])
      ]);
    }

    function ensureGeoMap() {
      if (geoMap) return geoMap;
      if (!window.L) return null;
      geoMap = L.map('geoMap', { scrollWheelZoom: false }).setView([18, 0], 2);
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
        attribution: 'Tiles &copy; Esri',
        maxZoom: 19
      }).addTo(geoMap);
      geoMapLayer = L.layerGroup().addTo(geoMap);
      return geoMap;
    }

    function validGeoLocation(location) {
      return location && Number.isFinite(Number(location.latitude)) && Number.isFinite(Number(location.longitude)) &&
        Math.abs(Number(location.latitude)) <= 90 && Math.abs(Number(location.longitude)) <= 180;
    }

    function geoHostColorKey(host) {
      return String(host.id || host.label || 'SSH host');
    }

    function geoHostColors(hosts) {
      const huePalette = [0, 20, 42, 60, 110, 140, 165, 190, 215, 240, 265, 290, 315, 340, 10, 30, 50, 70, 125, 155, 180, 205, 230, 255, 280, 305, 330, 350, 5, 25, 45, 80];
      const usedHues = new Set();
      const colors = new Map();
      [...new Set(hosts.map(geoHostColorKey))].sort().forEach((id, index) => {
        let hue = huePalette[index] ?? Math.round((index * 137.508) % 360);
        while (usedHues.has(hue)) hue = (hue + 137) % 360;
        usedHues.add(hue);
        colors.set(id, `hsl(${hue} 92% 58%)`);
      });
      return colors;
    }

    function geoUnwrapLongitude(longitude, referenceLongitude) {
      const lng = Number(longitude);
      const reference = Number.isFinite(Number(referenceLongitude)) ? Number(referenceLongitude) : 0;
      const delta = ((lng - reference + 540) % 360 + 360) % 360 - 180;
      return reference + delta;
    }

    function geoMapPoint(location, referenceLongitude) {
      return [
        Number(location.latitude),
        geoUnwrapLongitude(location.longitude, referenceLongitude)
      ];
    }

    function geoRoutePoints(map, start, end, routeIndex, routeCount) {
      const zoom = 3;
      const from = map.project(L.latLng(start[0], start[1]), zoom);
      const to = map.project(L.latLng(end[0], end[1]), zoom);

      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const length = Math.hypot(dx, dy);
      if (length < 1) return [start, end];

      const normalX = -dy / length;
      const normalY = dx / length;
      const lane = routeIndex - (routeCount - 1) / 2;
      const spacing = Math.min(72, 420 / Math.max(1, routeCount - 1));
      const offset = lane * spacing;
      const control1 = L.point(from.x + dx / 3 + normalX * offset, from.y + dy / 3 + normalY * offset);
      const control2 = L.point(from.x + 2 * dx / 3 + normalX * offset, from.y + 2 * dy / 3 + normalY * offset);
      const points = [];

      for (let step = 0; step <= 48; step += 1) {
        const t = step / 48;
        const inverse = 1 - t;
        const x = inverse ** 3 * from.x + 3 * inverse ** 2 * t * control1.x + 3 * inverse * t ** 2 * control2.x + t ** 3 * to.x;
        const y = inverse ** 3 * from.y + 3 * inverse ** 2 * t * control1.y + 3 * inverse * t ** 2 * control2.y + t ** 3 * to.y;
        const location = map.unproject(L.point(x, y), zoom);
        points.push([location.lat, location.lng]);
      }
      points[0] = [Number(start[0]), Number(start[1])];
      points[points.length - 1] = [Number(end[0]), Number(end[1])];
      return points;
    }

    function geoRoutePointAt(points, t) {
      if (!points.length) return null;
      if (points.length === 1) return points[0];
      const clamped = Math.max(0, Math.min(1, t));
      const scaled = clamped * (points.length - 1);
      const index = Math.min(points.length - 2, Math.floor(scaled));
      const ratio = scaled - index;
      const start = points[index];
      const end = points[index + 1];
      return [
        start[0] + (end[0] - start[0]) * ratio,
        start[1] + (end[1] - start[1]) * ratio
      ];
    }

    function geoRouteSegment(points, fromT, toT, steps = 10) {
      const segment = [];
      for (let step = 0; step <= steps; step += 1) {
        const point = geoRoutePointAt(points, fromT + (toT - fromT) * (step / steps));
        if (point) segment.push(point);
      }
      return segment;
    }

    function geoLocationName(location) {
      return [location?.city, location?.region, location?.country].filter(Boolean).join(', ') || 'Approximate location';
    }

    function geoPopup(label, ip, location, status) {
      const content = document.createElement('div');
      const name = document.createElement('strong');
      name.textContent = label;
      const address = document.createElement('div');
      address.textContent = ip || 'Public IP unavailable';
      const place = document.createElement('div');
      place.textContent = geoLocationName(location);
      const accuracy = document.createElement('small');
      accuracy.className = 'geo-popup-accuracy';
      accuracy.textContent = location?.accuracy || 'Approximate public-IP geolocation';
      const state = document.createElement('div');
      state.textContent = status;
      content.append(name, address, place, accuracy, state);
      return content;
    }

    function renderGeoDashMap(data) {
      const map = ensureGeoMap();
      if (!map) {
        $('geoMapCaption').textContent = 'Map library failed to load';
        return 0;
      }
      geoMapLayer.clearLayers();
      geoRouteAnimations = [];
      geoRouteParticles = [];
      geoRouteStartTime = performance.now();
      const origin = data.origin || {};
      const originLocation = validGeoLocation(origin.location) ? origin.location : null;
      const originPoint = originLocation ? geoMapPoint(originLocation, Number(originLocation.longitude)) : null;
      const referenceLongitude = originPoint ? originPoint[1] : 0;
      const hosts = Array.isArray(data.hosts) ? data.hosts : [];
      const mappedHosts = hosts.filter((host) => validGeoLocation(host.location));
      const hostColors = geoHostColors(hosts);
      const coordinates = [];

      if (originPoint) {
        coordinates.push(originPoint);
        L.circleMarker(originPoint, {
          radius: 8,
          color: '#f4f4f6',
          weight: 2,
          fillColor: '#b8b8bd',
          fillOpacity: 0.95
        }).bindPopup(geoPopup('This device', origin.publicIp || origin.ip, originLocation, `Local IP: ${(origin.localIps || []).join(', ') || 'Unavailable'}`)).addTo(geoMapLayer);
      }

      const routedHosts = originLocation
        ? mappedHosts.filter((host) => host.status === 'connected')
        : [];
      routedHosts.forEach((host, routeIndex) => {
        const point = geoMapPoint(host.location, referenceLongitude);
        const flowColor = hostColors.get(geoHostColorKey(host)) || '#ff6b4a';
        const routePoints = geoRoutePoints(map, originPoint, point, routeIndex, routedHosts.length);
        L.polyline(routePoints, {
          color: flowColor,
          weight: 2.2,
          opacity: 0.96,
          dashArray: '5 14',
          className: 'geo-signal-line'
        }).addTo(geoMapLayer);

        const pulseLine = L.polyline([routePoints[0]], {
          color: flowColor,
          weight: 2,
          opacity: 0,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: false,
          className: 'geo-route-pulse'
        }).addTo(geoMapLayer);
        if (pulseLine._path) {
          pulseLine._path.style.filter = `drop-shadow(0 0 6px ${flowColor})`;
        }

        const halo = L.circleMarker(routePoints[0], {
          radius: 2,
          stroke: false,
          fillColor: flowColor,
          fillOpacity: 0,
          interactive: false,
          className: 'geo-route-halo'
        }).addTo(geoMapLayer);
        if (halo._path) {
          halo._path.style.filter = 'blur(4px)';
        }

        const core = L.circleMarker(routePoints[0], {
          radius: 1,
          stroke: false,
          fillColor: '#ffffff',
          fillOpacity: 0,
          interactive: false,
          className: 'geo-route-orb'
        }).addTo(geoMapLayer);

        geoRouteAnimations.push({
          points: routePoints,
          line: pulseLine,
          halo,
          core,
          color: flowColor,
          duration: 3.8 + (routeIndex % 4) * 0.45,
          phase: routeIndex * 0.37,
          nextEmit: 0
        });
      });
      if (geoRouteAnimations.length) startGeoRouteAnimation();

      mappedHosts.forEach((host) => {
        const location = host.location;
        const point = geoMapPoint(location, referenceLongitude);
        const flowColor = hostColors.get(geoHostColorKey(host)) || '#ff6b4a';
        const accesses = Array.isArray(host.accesses) ? host.accesses : [];
        const accessSummary = accesses.length
          ? accesses.map((access) => `${access.user} from ${access.source}`).join(', ')
          : `Configured SSH account: ${host.configuredUser || 'unknown'}; no active interactive session detected`;
        coordinates.push(point);
        accesses.filter((access) => validGeoLocation(access.location)).forEach((access) => {
          const accessPoint = geoMapPoint(access.location, referenceLongitude);
          coordinates.push(accessPoint);
          if (host.status === 'connected' && access.source !== (origin.publicIp || origin.ip)) {
            L.circleMarker(accessPoint, {
              radius: 5,
              color: flowColor,
              weight: 1.6,
              fillColor: flowColor,
              fillOpacity: 0.95
            }).bindPopup(geoPopup(`${access.user} · ${host.label}`, access.source, access.location,
              `Active SSH session · ${access.tty} · since ${access.since || 'unknown'}`)).addTo(geoMapLayer);
          }
        });
        L.circleMarker(point, {
          radius: host.status === 'connected' ? 7 : 6,
          color: flowColor,
          weight: 2,
          fillColor: flowColor,
          fillOpacity: host.status === 'connected' ? 0.95 : 0.42
        }).bindPopup(geoPopup(host.label, host.ip, location, `${host.status} · ${accessSummary}`)).addTo(geoMapLayer);
      });

      if (coordinates.length && (!geoMapHasFit || coordinates.some((point) => !map.getBounds().contains(point)))) {
        if (coordinates.length === 1) map.setView(coordinates[0], 4);
        else map.fitBounds(L.latLngBounds(coordinates).pad(0.18), { maxZoom: 5 });
        geoMapHasFit = true;
      }
      const mappedPaths = routedHosts.length;
      const originSummary = origin.country ? `${origin.country} · ${origin.publicIp || origin.ip || 'public IP unavailable'}` : 'Device location unavailable';
      const localSummary = (origin.localIps || []).length ? ` · local ${origin.localIps.join(', ')}` : '';
      const mappedAccesses = hosts.reduce((count, host) => count + (host.accesses || []).filter((access) => validGeoLocation(access.location)).length, 0);
      $('geoMapCaption').textContent = `${originSummary}${localSummary} · ${mappedHosts.length} host locations · ${mappedPaths} SSH paths · ${mappedAccesses} interactive access locations · approximate IP geolocation`;
      requestAnimationFrame(() => map.invalidateSize());
      return mappedHosts.length;
    }

    function updateGeoRouteAnimation(now, dt) {
      if (!geoMap || !geoMapLayer) return;
      const elapsed = (now - geoRouteStartTime) / 1000;

      geoRouteAnimations.forEach((animation) => {
        const points = animation.points;
        if (!points || points.length < 2) return;
        const progress = (((elapsed / animation.duration) + animation.phase) % 1 + 1) % 1;
        const pulse = 0.22 + 0.78 * Math.sin(Math.PI * progress);
        const point = geoRoutePointAt(points, progress);
        if (!point) return;

        const tail = Math.max(0, progress - 0.18);
        animation.line.setLatLngs(geoRouteSegment(points, tail, progress, 12));
        animation.line.setStyle({
          weight: 1.4 + 5.2 * pulse,
          opacity: 0.2 + 0.8 * pulse
        });

        animation.halo.setLatLng(point);
        animation.halo.setStyle({
          radius: 4 + 15 * pulse,
          fillOpacity: 0.08 + 0.16 * pulse
        });

        animation.core.setLatLng(point);
        animation.core.setStyle({
          radius: 1.4 + 3.2 * pulse,
          fillOpacity: 0.4 + 0.6 * pulse
        });

        const spawnWindow = progress > 0.08 && progress < 0.68 && pulse > 0.55;
        if (spawnWindow && now >= animation.nextEmit && geoRouteParticles.length < 40) {
          const count = 1;
          for (let index = 0; index < count; index += 1) {
            const angle = Math.random() * Math.PI * 2;
            const speed = 0.18 + Math.random() * 0.55;
            const life = 0.45 + Math.random() * 0.65;
            const lat = point[0] + (Math.random() - 0.5) * 0.35;
            const lng = point[1] + (Math.random() - 0.5) * 0.35;
            const radius = 1.2 + Math.random() * 1.8;
            const marker = L.circleMarker([lat, lng], {
              radius,
              stroke: false,
              fillColor: animation.color,
              fillOpacity: 0.95,
              interactive: false,
              className: 'geo-route-spark'
            }).addTo(geoMapLayer);
            geoRouteParticles.push({
              marker,
              lat,
              lng,
              baseRadius: radius,
              vLat: Math.sin(angle) * speed * 0.6 - 0.06,
              vLng: (Math.cos(angle) * speed) / Math.max(0.25, Math.cos(lat * Math.PI / 180)),
              life,
              maxLife: life
            });
          }
          animation.nextEmit = now + 140 + Math.random() * 160;
        }
      });

      for (let index = geoRouteParticles.length - 1; index >= 0; index -= 1) {
        const particle = geoRouteParticles[index];
        particle.life -= dt;
        if (particle.life <= 0) {
          if (geoMapLayer.hasLayer(particle.marker)) geoMapLayer.removeLayer(particle.marker);
          geoRouteParticles.splice(index, 1);
          continue;
        }
        particle.lat += particle.vLat * dt;
        particle.lng += particle.vLng * dt;
        particle.marker.setLatLng([particle.lat, particle.lng]);
        const alpha = particle.life / particle.maxLife;
        particle.marker.setStyle({
          radius: particle.baseRadius * (0.5 + 0.7 * alpha),
          fillOpacity: alpha * 0.95
        });
      }
    }

    function geoRouteAnimationLoop(now) {
      geoRouteFrame = 0;
      if (!$('panel-geodash')?.classList.contains('active') || !geoRouteAnimations.length) return;
      if (now - geoRouteLastFrame < 32) {
        geoRouteFrame = requestAnimationFrame(geoRouteAnimationLoop);
        return;
      }
      const dt = Math.min(0.05, Math.max(0, (now - geoRouteLastFrame) / 1000));
      geoRouteLastFrame = now;
      updateGeoRouteAnimation(now, dt);
      geoRouteFrame = requestAnimationFrame(geoRouteAnimationLoop);
    }

    function startGeoRouteAnimation() {
      if (geoRouteFrame) return;
      geoRouteLastFrame = performance.now();
      if (!geoRouteStartTime) geoRouteStartTime = geoRouteLastFrame;
      geoRouteFrame = requestAnimationFrame(geoRouteAnimationLoop);
    }

    function renderGeoDashHosts(hosts, updatedAt) {
      const list = $('geoHostList');
      if (!hosts.length) {
        list.innerHTML = '<div class="geodash-empty">No SSH profiles configured.</div>';
        return;
      }
      const hostColors = geoHostColors(hosts);
      list.innerHTML = `<table class="geodash-host-table">
        <thead><tr><th>Host</th><th>Last attempt</th><th>Country</th><th>Status</th><th>Interactive SSH sessions / source</th><th>IP</th></tr></thead>
        <tbody>${hosts.map((host) => {
          const state = host.status === 'connected' ? 'connected' : ['connecting', 'reconnecting'].includes(host.status) ? 'pending' : 'disconnected';
          const stamp = host.connectedAt ? new Date(host.connectedAt) : new Date(updatedAt);
          const lastAttempt = Number.isNaN(stamp.getTime()) ? '-' : stamp.toLocaleString([], { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit' });
          const country = host.country || host.location?.country || 'Unknown';
          const accesses = Array.isArray(host.accesses) ? host.accesses : [];
          const accessDetails = accesses.length
            ? accesses.map((access) => `${access.user} · ${access.source}${access.location ? ` · ${geoLocationName(access.location)}` : ' · location unavailable'}`).join(' | ')
            : `${host.configuredUser || 'Unknown account'} · no active interactive session`;
          const flowColor = hostColors.get(geoHostColorKey(host)) || '#4dd7bd';
          return `<tr>
            <td><div class="geodash-host-name"><i class="geodash-host-state ${state}"></i><i aria-hidden="true" class="geo-route-swatch" style="background:${flowColor}"></i><strong title="${esc(host.label)}">${esc(host.label)}</strong></div><span class="geo-table-address">${esc(host.address || 'Address unavailable')}</span></td>
            <td><span class="geo-table-ip">${esc(lastAttempt)}</span></td>
            <td><span class="geo-table-ip" title="${esc(country)}">${esc(country)}</span></td>
            <td><span class="geodash-matrix-status">${esc(host.status)}</span></td>
            <td><span class="geo-table-access" title="${esc(accessDetails)}">${esc(accessDetails)}</span></td>
            <td><span class="geo-table-ip" title="${esc(host.ip || 'Public IP unavailable')}">${esc(host.ip || '-')}</span></td>
          </tr>`;
        }).join('')}</tbody></table>`;
    }

    function setupCanvas(canvas) {
      if (!canvas) return null;
      const dpr = window.devicePixelRatio || 1;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width < 10 || height < 10) return null;
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      return { ctx, width, height };
    }

    function geoActivityWithAlpha(color, alpha) {
      const match = String(color).match(/^hsl\(\s*([\d.]+)[\s,]+([\d.]+)%[\s,]+([\d.]+)%\s*\)$/i);
      if (match) return `hsla(${match[1]}, ${match[2]}%, ${match[3]}%, ${Math.max(0, Math.min(1, alpha))})`;
      const hex = String(color).match(/^#([0-9a-f]{6})$/i);
      if (hex) {
        const value = parseInt(hex[1], 16);
        const r = (value >> 16) & 255;
        const g = (value >> 8) & 255;
        const b = value & 255;
        return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha))})`;
      }
      return color;
    }

    function geoActivityTruncate(ctx, text, maxWidth) {
      if (ctx.measureText(text).width <= maxWidth) return text;
      let result = text;
      while (result.length > 1 && ctx.measureText(`${result}…`).width > maxWidth) result = result.slice(0, -1);
      return `${result}…`;
    }

    function traceGeoActivityPath(ctx, points) {
      ctx.beginPath();
      points.forEach((point, index) => {
        if (index) ctx.lineTo(point.x, point.y);
        else ctx.moveTo(point.x, point.y);
      });
    }

    function renderGeoActivity(hostInput) {
      const canvas = $('geoActivityChart');
      if (!canvas) return;
      const hosts = Array.isArray(hostInput) ? hostInput : [];
      const pad = { left: 10, right: 14, top: 14, bottom: 18 };
      const gap = 4;
      const laneHeight = 30;
      const contentHeight = pad.top + pad.bottom + hosts.length * laneHeight + Math.max(0, hosts.length - 1) * gap;
      const targetHeight = Math.max(182, contentHeight);
      if (canvas.style.height !== `${targetHeight}px`) canvas.style.height = `${targetHeight}px`;

      const prepared = setupCanvas(canvas);
      if (!prepared) return;
      const { ctx, width, height } = prepared;
      const hostColors = geoHostColors(hosts);
      const labelWidth = Math.max(78, Math.round(width * 0.15));
      const plotLeft = Math.min(width - 90, labelWidth + 14);
      const plotRight = width - pad.right;
      const plotWidth = Math.max(40, plotRight - plotLeft);
      const availableHeight = height - pad.top - pad.bottom;

      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,.045)';
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 5]);
      for (let index = 0; index <= 4; index += 1) {
        const x = plotLeft + (plotWidth * index) / 4;
        ctx.beginPath();
        ctx.moveTo(x, pad.top - 2);
        ctx.lineTo(x, height - pad.bottom + 2);
        ctx.stroke();
      }
      ctx.restore();

      if (!hosts.length) {
        ctx.fillStyle = '#8b93a0';
        ctx.font = '10px monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('No SSH host activity history yet', width / 2, height / 2);
        return;
      }

      const totalLanesHeight = laneHeight * hosts.length + gap * (hosts.length - 1);
      const startY = pad.top + Math.max(0, (availableHeight - totalLanesHeight) / 2);

      hosts.forEach((host, laneIndex) => {
        const hostId = geoHostColorKey(host);
        const color = hostColors.get(hostId) || '#ff6b4a';
        const laneTop = startY + laneIndex * (laneHeight + gap);
        const laneBottom = laneTop + laneHeight;
        const laneCenter = laneTop + laneHeight / 2;
        const yTop = laneTop + Math.min(5, laneHeight * 0.2);
        const yBottom = laneBottom - Math.min(4, laneHeight * 0.16);

        ctx.fillStyle = laneIndex % 2 ? 'rgba(255,255,255,.022)' : 'rgba(255,255,255,.036)';
        ctx.fillRect(plotLeft, laneTop, plotWidth, laneHeight);
        ctx.strokeStyle = 'rgba(255,255,255,.05)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(plotLeft, laneBottom + gap / 2);
        ctx.lineTo(plotRight, laneBottom + gap / 2);
        ctx.stroke();

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = geoActivityWithAlpha(color, 0.2);
        ctx.beginPath();
        ctx.arc(18, laneCenter, Math.min(7, laneHeight * 0.4), 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(18, laneCenter, 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        ctx.save();
        ctx.font = '9px monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#cbd5df';
        const label = geoActivityTruncate(ctx, String(host.label || host.SSH_HOST || 'SSH host'), plotLeft - 30);
        ctx.fillText(label, 27, laneCenter);
        ctx.restore();

        const samples = (host.activity || host.history || [])
          .slice(-40)
          .map((value) => Math.max(0, Math.min(1, Number(value) || 0)));
        if (!samples.length) {
          ctx.save();
          ctx.font = '8.5px monospace';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = 'rgba(154,154,162,.65)';
          ctx.fillText('No activity history', plotLeft + 8, laneCenter);
          ctx.restore();
          return;
        }

        const yForValue = (value) => yBottom - value * (yBottom - yTop);
        const points = samples.length === 1
          ? [{ x: plotLeft, y: yForValue(samples[0]) }, { x: plotRight, y: yForValue(samples[0]) }]
          : samples.map((value, index) => ({
              x: plotLeft + (index / (samples.length - 1)) * plotWidth,
              y: yForValue(value)
            }));

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(points[0].x, laneBottom);
        points.forEach((point) => ctx.lineTo(point.x, point.y));
        ctx.lineTo(points[points.length - 1].x, laneBottom);
        ctx.closePath();
        const areaGradient = ctx.createLinearGradient(0, yTop, 0, laneBottom);
        areaGradient.addColorStop(0, geoActivityWithAlpha(color, 0.18));
        areaGradient.addColorStop(1, geoActivityWithAlpha(color, 0));
        ctx.fillStyle = areaGradient;
        ctx.fill();
        ctx.restore();

        ctx.save();
        traceGeoActivityPath(ctx, points);
        ctx.strokeStyle = geoActivityWithAlpha(color, 0.78);
        ctx.lineWidth = 1.4;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.stroke();
        ctx.restore();

        const lastPoint = points[points.length - 1];
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = geoActivityWithAlpha(color, 0.22);
        ctx.beginPath();
        ctx.arc(lastPoint.x, lastPoint.y, 5.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(lastPoint.x, lastPoint.y, 2.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,.75)';
        ctx.beginPath();
        ctx.arc(lastPoint.x, lastPoint.y, 1, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });

      ctx.save();
      ctx.fillStyle = '#8b93a0';
      ctx.font = '8.5px monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText('Persisted activity history', 10, height - 5);
      ctx.restore();
    }

    let deviceAddressCache = null;

    async function getDevicePublicIp() {
      try {
        const response = await fetch('https://api.ipify.org?format=json', { cache: 'no-store' });
        if (!response.ok) return '';
        const data = await response.json();
        return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(data.ip || '') ? data.ip : '';
      } catch (_) {
        return '';
      }
    }

    async function getDeviceLocalIps() {
      if (!window.RTCPeerConnection) return [];
      return await new Promise((resolve) => {
        const ips = new Set();
        let peer = null;
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          try { peer?.close(); } catch (_) {}
          resolve(Array.from(ips));
        };
        try {
          peer = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
          peer.createDataChannel('vyssh-address-check');
          peer.onicecandidate = (event) => {
            if (!event.candidate) { finish(); return; }
            const match = event.candidate.candidate.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/);
            if (!match) return;
            const ip = match[0];
            const octets = ip.split('.').map(Number);
            const privateIp = octets[0] === 10 || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) || (octets[0] === 192 && octets[1] === 168) || (octets[0] === 169 && octets[1] === 254);
            if (privateIp) ips.add(ip);
          };
          peer.createOffer().then((offer) => peer.setLocalDescription(offer)).catch(finish);
          setTimeout(finish, 1200);
        } catch (_) {
          finish();
        }
      });
    }

    async function getDeviceAddresses() {
      if (deviceAddressCache) return deviceAddressCache;
      const [publicIp, localIps] = await Promise.all([getDevicePublicIp(), getDeviceLocalIps()]);
      deviceAddressCache = { publicIp, localIps };
      return deviceAddressCache;
    }

    async function loadGeoDash() {
      if (geoDashBusy) return;
      geoDashBusy = true;
      const refreshButton = $('geoRefreshBtn');
      if (refreshButton) refreshButton.disabled = true;
      try {
        const addresses = await getDeviceAddresses();
        const query = new URLSearchParams();
        if (addresses.publicIp) query.set('publicIp', addresses.publicIp);
        if (addresses.localIps.length) query.set('localIps', addresses.localIps.join(','));
        const data = await requestJson('/api/geodash' + (query.size ? `?${query}` : ''));
        if (!data.ok) throw new Error(data.message || 'Failed to load GeoDash data');
        geoLastData = data;
        const hosts = Array.isArray(data.hosts) ? data.hosts : [];
        const connectedCount = hosts.filter((host) => host.status === 'connected').length;
        $('geoConnectedCount').textContent = String(connectedCount);
        $('geoHostCount').textContent = String(hosts.length);
        const mapSignature = geoDashMapSignature(data);
        if (mapSignature !== geoMapSignature) {
          geoMapSignature = mapSignature;
          $('geoMappedCount').textContent = String(renderGeoDashMap(data));
        }
        $('geoUpdated').textContent = `Updated ${new Date(data.updatedAt || Date.now()).toLocaleTimeString()}`;
        renderGeoDashHosts(hosts, data.updatedAt);
        renderGeoActivity(hosts);
      } catch (error) {
        $('geoUpdated').textContent = 'Update failed';
        $('geoMapCaption').textContent = error.message || 'Unable to load GeoDash data';
      } finally {
        geoDashBusy = false;
        if (refreshButton) refreshButton.disabled = false;
      }
    }

    $('geoRefreshBtn')?.addEventListener('click', loadGeoDash);
    let geoMapResizeTimer = 0;
    window.addEventListener('resize', () => {
      if (!geoMap || !$('panel-geodash')?.classList.contains('active')) return;
      clearTimeout(geoMapResizeTimer);
      geoMapResizeTimer = setTimeout(() => {
        try { geoMap.invalidateSize({ animate: false }); } catch (_) {}
      }, 180);
    });
    if (window.ResizeObserver) {
      const geoChartObserver = new ResizeObserver(() => {
        if (!geoLastData || !$('panel-geodash')?.classList.contains('active')) return;
        const hosts = Array.isArray(geoLastData.hosts) ? geoLastData.hosts : [];
        renderGeoActivity(hosts);
      });
      ['geoActivityChart'].forEach((id) => {
        if ($(id)) geoChartObserver.observe($(id));
      });
    }
    setInterval(() => {
      if ($('panel-geodash')?.classList.contains('active')) loadGeoDash();
    }, 30000);

    function sendResize() {
      if (ws && ws.readyState === 1 && term) ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
    }

    function fitTerminal() {
      cancelAnimationFrame(fitFrame);
      fitFrame = requestAnimationFrame(() => {
        if (!term || !fitAddon || !$('terminal').offsetWidth) return;
        try {
          fitAddon.fit();
          sendResize();
        } catch (_) {}
      });
    }

    function initTerminal() {
      if (term) return;
      if (!window.Terminal) throw new Error('xterm.js failed to load');
      const FitAddonClass = window.FitAddon?.FitAddon || window.FitAddon;
      term = new Terminal({
        cursorBlink: true,
        fontSize: smallQuery.matches ? 12 : 13.5,
        fontFamily: 'Consolas, Menlo, monospace',
        theme: { background: '#050507', foreground: '#e6edf3', cursor: '#e5e5e5', selectionBackground: 'rgba(255,255,255,.25)' }
      });
      if (FitAddonClass) {
        fitAddon = new FitAddonClass();
        term.loadAddon(fitAddon);
      }
      term.open($('terminal'));
      term.onData((data) => { if (ws && ws.readyState === 1) ws.send(data); });
      new ResizeObserver(fitTerminal).observe($('terminal'));
      smallQuery.addEventListener('change', () => {
        term.options.fontSize = smallQuery.matches ? 12 : 13.5;
        fitTerminal();
      });
    }

    function setTermStatus(text, color) {
      $('termStatus').textContent = '';
      $('termStatus').hidden = true;
      $('termDot').style.color = color;
    }

    async function connectTerminal(autoRetry = true, options = {}) {
      if (!activeTerminalSessionId) {
        try {
          await loadTerminalSessions();
        } catch (e) {
          setTermStatus('Failed to load terminal session', '#ef4444');
          return;
        }
      }
      let status;
      try {
        const res = await fetch(withHost('/ssh/status'));
        status = await res.json();
      } catch (_) {
        setTermStatus('Failed to check SSH status', '#ef4444');
        return;
      }

      const isConfigured = Boolean(status.sshHost && status.sshUsername);
      const isConnected = status.status === 'connected';

      if (!isConfigured) {
        setTermStatus('SSH not configured', '#f59e0b');
        term?.write('\r\n[SSH] Configure SSH in Settings first.\r\n');
        return;
      }
      if (!isConnected) {
        setTermStatus('SSH not connected', '#f59e0b');
        term?.write('\r\n[SSH] SSH not connected. Connect SSH in Settings first.\r\n');
        return;
      }

      try {
        initTerminal();
      } catch (e) {
        setTermStatus('Init error: ' + e.message, '#ef4444');
        return;
      }
      clearTimeout(termReconnectTimer);
      if (ws && ws.readyState <= 1) {
        try {
          ws.onclose = null;
          ws.onerror = null;
          ws.close();
        } catch (_) {}
      }
      const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
      const query = new URLSearchParams({ sessionId: activeTerminalSessionId });
      if (activeHostId) query.set('hostId', activeHostId);
      if (options.reset) query.set('reset', '1');
      const socket = new WebSocket(`${protocol}://${location.host}/ws/terminal?${query}`);
      ws = socket;
      lastTermError = '';
      setTermStatus('Connecting...', '#f59e0b');
      socket.onopen = () => {
        if (ws !== socket) return;
        setTermStatus('', '#e5e5e5');
        fitTerminal();
        if ($('panel-status').classList.contains('active') && !touchQuery.matches) term.focus();
      };
      socket.onmessage = (e) => {
        if (ws !== socket) return;
        const message = typeof e.data === 'string' ? e.data : '';
        if (!message) return;
        if (message.includes('[SSH ERROR]') || message.includes('[SSH] Not configured') || isSshNotConnected(message)) lastTermError = message.replace(/\r?\n/g, ' ').trim();
        term.write(message);
      };
      socket.onclose = () => {
        if (ws !== socket) return;
        const notConfigured = lastTermError && /not configured/i.test(lastTermError);
        const sshDown = lastTermError && isSshNotConnected(lastTermError);
        setTermStatus(notConfigured ? 'SSH not configured' : sshDown ? 'SSH not connected' : 'Disconnected', '#f59e0b');
        clearTimeout(termReconnectTimer);

        if (notConfigured || !autoRetry) return;

        fetch(withHost('/ssh/status')).then(async (r) => {
          try {
            const st = await r.json();
            if (st.status === 'connected') {
              setTermStatus('SSH connected, trying the terminal...', '#e5e5e5');
              termReconnectTimer = setTimeout(() => connectTerminal(true), 3000);
            } else {
              setTermStatus('Waiting for SSH to connect...', '#f59e0b');
              termReconnectTimer = setTimeout(() => connectTerminal(true), 5000);
            }
          } catch (_) {
            termReconnectTimer = setTimeout(() => connectTerminal(true), 5000);
          }
        });
      };
      socket.onerror = () => {
        if (ws !== socket) return;
        const sshDown = lastTermError && isSshNotConnected(lastTermError);
        setTermStatus(sshDown ? 'SSH not connected' : 'Error', sshDown ? '#f59e0b' : '#ef4444');
      };
    }
    $('termConnectBtn').onclick = () => connectTerminal(true);
    $('termClearBtn').onclick = () => {
      term?.clear();
      if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'clear' }));
    };
    async function loadTerminalSessions() {
      const data = await requestJson('/api/terminal/sessions');
      if (!data.ok || !Array.isArray(data.sessions) || !data.sessions.length) {
        throw new Error(data.message || 'No terminal session');
      }
      terminalSessionChoices = data.sessions;
      if (!terminalSessionChoices.some((session) => session.id === activeTerminalSessionId)) {
        activeTerminalSessionId = data.defaultSessionId || terminalSessionChoices[0].id;
      }
      const activeSession = terminalSessionChoices.find((session) => session.id === activeTerminalSessionId);
      const sessionName = activeSession ? activeSession.name : 'Select session';
      $('termSessionsBtn').title = `Active session: ${sessionName} · Manage sessions`;
      $('termSessionsBtn').setAttribute('aria-label', `Select a terminal session; active: ${sessionName}`);
      localStorage.setItem(terminalSessionStoreKey(), activeTerminalSessionId);
    }

    async function switchTerminalSession(sessionId) {
      if (!sessionId || sessionId === activeTerminalSessionId) return;
      activeTerminalSessionId = sessionId;
      localStorage.setItem(terminalSessionStoreKey(), activeTerminalSessionId);
      await loadTerminalSessions();
      term?.reset();
      await connectTerminal(true);
      if ($('panel-ports').classList.contains('active')) loadPorts();
    }

    async function createTerminalSession() {
      $('termSessionsBtn').disabled = true;
      try {
        const data = await requestJson('/api/terminal/sessions', { method: 'POST' });
        if (!data.ok || !data.session?.id) throw new Error(data.message || 'Failed to create session');
        activeTerminalSessionId = data.session.id;
        localStorage.setItem(terminalSessionStoreKey(), activeTerminalSessionId);
        await loadTerminalSessions();
        term?.reset();
        await connectTerminal(true);
        if ($('panel-ports').classList.contains('active')) loadPorts();
      } catch (e) {
        await notifyError('Failed to create session', e.message);
      } finally {
        $('termSessionsBtn').disabled = false;
      }
    }

    async function closeTerminalSession() {
      if (terminalSessionChoices.length <= 1) return;
      const result = await notify({
        icon: 'warning',
        title: 'Close terminal session?',
        text: 'The shell in this session will be stopped. Other sessions keep running.',
        showCancelButton: true,
        confirmButtonText: 'Close session',
        cancelButtonText: 'Cancel',
        confirmButtonColor: '#e11d48'
      });
      if (!result.isConfirmed) return;

      const previousSessionId = activeTerminalSessionId;
      $('termSessionsBtn').disabled = true;
      if (ws) {
        const socket = ws;
        ws = null;
        socket.onopen = null;
        socket.onmessage = null;
        socket.onclose = null;
        socket.onerror = null;
        socket.close();
      }
      try {
        const data = await requestJson(`/api/terminal/sessions/${encodeURIComponent(previousSessionId)}`, { method: 'DELETE' });
        if (!data.ok) throw new Error(data.message || 'Failed to close session');
        activeTerminalSessionId = data.defaultSessionId;
        localStorage.setItem(terminalSessionStoreKey(), activeTerminalSessionId);
        await loadTerminalSessions();
        term?.reset();
        await connectTerminal(true);
        if ($('panel-ports').classList.contains('active')) loadPorts();
      } catch (e) {
        activeTerminalSessionId = previousSessionId;
        localStorage.setItem(terminalSessionStoreKey(), activeTerminalSessionId);
        await loadTerminalSessions().catch(() => {});
        await notifyError('Failed to close session', e.message);
        await connectTerminal(true);
      } finally {
        $('termSessionsBtn').disabled = false;
      }
    }

    async function showTerminalSessions() {
      try {
        await loadTerminalSessions();
      } catch (e) {
        await notifyError('Failed to load session', e.message);
        return;
      }
      const sessions = terminalSessionChoices.map((session) => {
        const selected = session.id === activeTerminalSessionId;
        const activity = session.active ? 'Shell aktif' : 'Not connected';
        return `<button aria-pressed="${selected}" class="term-session-option${selected ? ' active' : ''}" data-terminal-session="${esc(session.id)}" type="button">
          <span class="term-session-option-icon"><i class="fa-solid fa-terminal"></i></span>
          <span class="term-session-option-copy"><strong>${esc(session.name)}</strong><small>${activity} · ${session.clients} klien</small></span>
          <span class="term-session-option-check"><i class="fa-solid fa-check"></i></span>
        </button>`;
      }).join('');

      await Swal.fire({
        title: 'Terminal Sessions',
        html: `<div class="term-session-manager">
          <p class="term-session-hint">Pick a session to reconnect to its shell and history.</p>
          <div class="term-session-list">${sessions}</div>
          <div class="term-session-actions">
            <button class="btn btn-sm btn-primary" data-new-terminal-session type="button"><i class="fa-solid fa-plus"></i> New session</button>
            <button class="btn btn-sm btn-danger" data-close-terminal-session type="button" ${terminalSessionChoices.length <= 1 ? 'disabled' : ''}><i class="fa-solid fa-xmark"></i> Close session</button>
          </div>
        </div>`,
        showConfirmButton: false,
        showCancelButton: true,
        cancelButtonText: 'Done',
        background: '#19191e',
        color: '#f4f4f6',
        customClass: { popup: 'term-session-popup', htmlContainer: 'term-session-html' },
        didOpen: () => {
          Swal.getHtmlContainer().addEventListener('click', async (event) => {
            const option = event.target.closest('[data-terminal-session]');
            if (option) {
              Swal.close();
              await switchTerminalSession(option.dataset.terminalSession);
              return;
            }
            if (event.target.closest('[data-new-terminal-session]')) {
              Swal.close();
              await createTerminalSession();
              return;
            }
            if (event.target.closest('[data-close-terminal-session]') && terminalSessionChoices.length > 1) {
              Swal.close();
              await closeTerminalSession();
            }
          });
        }
      });
    }

    $('termSessionsBtn').onclick = showTerminalSessions;

    const RUNTIME_DEFAULTS = {
      node: { label: 'Node.js', command: 'node index.js', installCommand: "if [ -f package.json ]; then npm install; else echo '[vyssh] No package.json, skipping dependency install'; fi", icon: 'fa-brands fa-node-js', detail: 'JavaScript runtime' },
      python: { label: 'Python', command: 'python3 main.py', installCommand: "if [ -f requirements.txt ]; then python3 -m venv .venv && .venv/bin/python -m pip install -r requirements.txt; else echo '[vyssh] No requirements.txt, skipping dependency install'; fi", icon: 'fa-brands fa-python', detail: 'Python 3' },
      php: { label: 'PHP', command: 'php -S 0.0.0.0:8000', installCommand: "if [ -f composer.json ]; then composer install; else echo '[vyssh] No composer.json, skipping dependency install'; fi", icon: 'fa-brands fa-php', detail: 'PHP CLI server' },
      go: { label: 'Go', command: 'go run .', installCommand: "if [ -f go.mod ]; then go mod download; else echo '[vyssh] No go.mod, skipping dependency install'; fi", icon: 'fa-brands fa-golang', detail: 'Go toolchain' },
      docker: { label: 'Docker', command: 'docker compose up', installCommand: "if [ -f compose.yaml ] || [ -f compose.yml ] || [ -f docker-compose.yaml ] || [ -f docker-compose.yml ]; then docker compose pull; else echo '[vyssh] No Compose file, skipping image pull'; fi", icon: 'fa-brands fa-docker', detail: 'Docker Engine & Compose' }
    };
    let runtimeActionBusy = false;
    let runtimeStatusBusy = false;
    let lastRuntimeLogs = '';
    let latestRuntimeState = { running: false };

    function runtimeSetupStoreKey() {
      return `vyssh_runtime_setup${activeHostId ? '_' + activeHostId : ''}`;
    }

    function runtimeLogStoreKey(hostId = activeHostId) {
      return `vyssh_runtime_logs${hostId ? '_' + hostId : ''}`;
    }

    function readStoredRuntimeLogs(hostId) {
      try {
        const logs = JSON.parse(localStorage.getItem(runtimeLogStoreKey(hostId)) || '[]');
        return Array.isArray(logs) ? logs.filter((line) => typeof line === 'string').slice(-600) : [];
      } catch (_) {
        return [];
      }
    }

    function persistRuntimeLogs(hostId, logs) {
      if (!logs.length) return;
      try {
        localStorage.setItem(runtimeLogStoreKey(hostId), JSON.stringify(logs.slice(-600).map((line) => line.slice(0, 4000))));
      } catch (_) {}
    }

    function runtimeLogTone(line) {
      const message = String(line || '').replace(/^\[vyssh\]\s*/i, '');
      if (/\b(?:error|failed|failure|fatal|exception|denied)\b|working directory not found|process exited \((?!0\))/i.test(message)) return 'error';
      if (/\b(?:warning|warn|skip(?:ping)?|could not|not found)\b/i.test(message)) return 'warning';
      if (/\b(?:success|ready|running|started|starting|installed|installing|completed)\b|process exited \(0\)/i.test(message)) return 'success';
      if (/^\s*(?:\$|>)/.test(message)) return 'command';
      return 'info';
    }

    function renderRuntimeLogLines(output, text) {
      const fragment = document.createDocumentFragment();
      String(text || '').split('\n').forEach((line) => {
        const row = document.createElement('span');
        row.className = 'runtime-log-line';
        row.dataset.tone = runtimeLogTone(line);
        const prefix = line.match(/^(\[vyssh\])(\s*)(.*)$/i);
        if (prefix) {
          const label = document.createElement('span');
          label.className = 'runtime-log-prefix';
          label.textContent = prefix[1];
          row.append(label, document.createTextNode(prefix[2]));
          const message = document.createElement('span');
          message.className = 'runtime-log-message';
          message.textContent = prefix[3];
          row.append(message);
        } else {
          row.textContent = line;
        }
        fragment.append(row);
      });
      output.replaceChildren(fragment);
    }

    function readRuntimeSetup() {
      try {
        const saved = JSON.parse(localStorage.getItem(runtimeSetupStoreKey()) || '{}');
        const runtime = Object.hasOwn(RUNTIME_DEFAULTS, saved.runtime) ? saved.runtime : 'node';
        const command = typeof saved.command === 'string' && saved.command.trim()
          ? saved.command.trim().slice(0, 1000)
          : RUNTIME_DEFAULTS[runtime].command;
        const cwd = typeof saved.cwd === 'string' && saved.cwd.trim() ? saved.cwd.trim().slice(0, 512) : '.';
        const installCommand = typeof saved.installCommand === 'string'
          ? saved.installCommand.slice(0, 1000)
          : RUNTIME_DEFAULTS[runtime].installCommand;
        return { runtime, command, installCommand, cwd, interactiveInput: saved.interactiveInput === true };
      } catch (_) {
        return { runtime: 'node', command: RUNTIME_DEFAULTS.node.command, installCommand: RUNTIME_DEFAULTS.node.installCommand, cwd: '.', interactiveInput: false };
      }
    }

    function renderRuntimeState(data, hostId = activeHostId) {
      const state = data || {};
      latestRuntimeState = { ...state };
      const runtime = RUNTIME_DEFAULTS[state.runtime]?.label;
      const status = $('runtimeStatus');
      status.dataset.state = state.running ? 'running' : state.error ? 'error' : 'idle';
      status.textContent = state.running ? `${runtime || 'Runtime'} running` : activeHostId ? 'Stopped' : 'Select host';

      const serverLogs = Array.isArray(state.logs) ? state.logs.slice(-600) : [];
      if (serverLogs.length) persistRuntimeLogs(hostId, serverLogs);
      const logs = (serverLogs.length ? serverLogs : readStoredRuntimeLogs(hostId)).join('\n');
      const placeholder = state.running ? '[vyssh] Waiting for output...' : '[vyssh] Runtime is stopped.';
      const scrollKey = `${hostId || ''}\n${logs || placeholder}`;
      if (scrollKey !== lastRuntimeLogs) {
        const output = $('runtimeLogs');
        const wasAtBottom = output.scrollHeight - output.scrollTop - output.clientHeight < 48;
        renderRuntimeLogLines(output, logs || placeholder);
        lastRuntimeLogs = scrollKey;
        if (wasAtBottom) output.scrollTop = output.scrollHeight;
      }

      const startStopButton = $('runtimeStartBtn');
      startStopButton.dataset.action = state.running ? 'stop' : 'start';
      startStopButton.innerHTML = state.running
        ? '<i class="fa-solid fa-stop"></i><span>Stop</span>'
        : '<i class="fa-solid fa-play"></i><span>Start</span>';
      startStopButton.classList.toggle('btn-primary', !state.running);
      startStopButton.classList.toggle('btn-danger', !!state.running);
      startStopButton.setAttribute('aria-label', state.running ? 'Stop runtime' : 'Start runtime');
      startStopButton.title = state.running ? 'Stop runtime' : 'Start runtime';
      startStopButton.disabled = runtimeActionBusy || !activeHostId;
      $('runtimeRestartBtn').disabled = runtimeActionBusy || !activeHostId || !state.running;
      $('runtimeClearBtn').disabled = runtimeActionBusy || !activeHostId || (!logs && !serverLogs.length);
      const inputForm = $('runtimeInputForm');
      const showInput = !!state.running && (!!state.inputRequired || !!state.interactiveInput);
      inputForm.hidden = !showInput;
      const input = $('runtimeInput');
      const inputType = state.inputType === 'password' ? 'password' : 'text';
      if (input.type !== inputType) input.type = inputType;
      input.autocomplete = inputType === 'password' ? 'current-password' : 'off';
      input.placeholder = state.inputRequired
        ? (inputType === 'password' ? 'Password required' : 'Input required')
        : 'Send input to the running process...';
      if (showInput && document.activeElement !== input) input.focus();
    }

    async function loadRuntimeStatus() {
      if (runtimeStatusBusy) return;
      runtimeStatusBusy = true;
      const requestedHost = activeHostId;
      try {
        const data = await requestJson('/api/runtime/status');
        if (requestedHost !== activeHostId) return;
        if (!data.ok) throw new Error(data.message || 'Failed to load runtime status');
        renderRuntimeState(data, requestedHost);
      } catch (error) {
        if (requestedHost === activeHostId) {
          $('runtimeStatus').dataset.state = 'error';
          $('runtimeStatus').textContent = error.message || 'Runtime status unavailable';
        }
      } finally {
        runtimeStatusBusy = false;
      }
    }

    async function runRuntimeAction(action) {
      const hostId = activeHostId;
      const setup = action === 'stop' ? {} : readRuntimeSetup();
      runtimeActionBusy = true;
      renderRuntimeState(latestRuntimeState);
      try {
        const data = await requestJson(`/api/runtime/${action}`, jsonPost(setup));
        if (!data.ok) throw new Error(data.message || `Failed to ${action} runtime`);
        if (hostId !== activeHostId) return;
        lastRuntimeLogs = '';
        renderRuntimeState(data, hostId);
        await loadRuntimeStatus();
      } catch (error) {
        await notifyError(`Runtime ${action} failed`, error.message);
      } finally {
        runtimeActionBusy = false;
        await loadRuntimeStatus();
      }
    }

    async function showRuntimeSetup() {
      const setup = readRuntimeSetup();
      const options = Object.entries(RUNTIME_DEFAULTS).map(([key, runtime]) =>
        `<label class="runtime-type-option${key === setup.runtime ? ' selected' : ''}">
          <input aria-label="${esc(runtime.label)}" class="runtime-type-radio" name="runtimeSetupType" type="radio" value="${key}"${key === setup.runtime ? ' checked' : ''} />
          <span class="runtime-type-icon"><i class="${runtime.icon}"></i></span>
          <span class="runtime-type-copy"><strong>${esc(runtime.label)}</strong><small>${esc(runtime.detail)}</small></span>
          <span class="runtime-type-check"><i class="fa-solid fa-check"></i></span>
        </label>`
      ).join('');
      const result = await Swal.fire({
        title: 'Runtime setup',
        html: `<div class="runtime-setup-form">
          <div class="runtime-setup-field"><span class="runtime-setup-label">Runtime type</span>
            <div aria-label="Runtime type" class="runtime-type-grid" id="runtimeSetupTypes" role="radiogroup">${options}</div>
          </div>
          <div class="runtime-setup-field"><label for="runtimeSetupCwd">Working directory</label>
            <input id="runtimeSetupCwd" maxlength="512" placeholder="~/project" value="${esc(setup.cwd)}" />
          </div>
          <div class="runtime-setup-field"><label for="runtimeSetupInstallCommand">Install command</label>
            <input class="runtime-setup-command" id="runtimeSetupInstallCommand" maxlength="1000" placeholder="Leave blank to skip dependency installation" value="${esc(setup.installCommand)}" />
          </div>
          <div class="runtime-setup-field"><label for="runtimeSetupCommand">Run command</label>
            <input class="runtime-setup-command" id="runtimeSetupCommand" maxlength="1000" value="${esc(setup.command)}" />
          </div>
          <div class="runtime-setup-field"><span class="runtime-setup-label">Input</span>
            <label class="runtime-setup-toggle" for="runtimeSetupInteractiveInput">
              <input id="runtimeSetupInteractiveInput" type="checkbox"${setup.interactiveInput ? ' checked' : ''} />
              <span>Code needs input — keep an input field visible while the runtime is running</span>
            </label>
          </div>
        </div>`,
        background: '#19191e',
        color: '#f4f4f6',
        showCancelButton: true,
        confirmButtonText: 'Save setup',
        cancelButtonText: 'Cancel',
        customClass: {
          popup: 'runtime-setup-popup',
          title: 'runtime-setup-title',
          htmlContainer: 'runtime-setup-html',
          actions: 'runtime-setup-actions',
          confirmButton: 'runtime-setup-confirm',
          cancelButton: 'runtime-setup-cancel'
        },
        didOpen: () => {
          let previousRuntime = setup.runtime;
          $('runtimeSetupTypes').addEventListener('change', (event) => {
            const selected = event.target.closest('input[name="runtimeSetupType"]');
            if (!selected) return;
            const command = $('runtimeSetupCommand');
            if (command.value.trim() === RUNTIME_DEFAULTS[previousRuntime].command) {
              command.value = RUNTIME_DEFAULTS[selected.value].command;
            }
            const installCommand = $('runtimeSetupInstallCommand');
            if (installCommand.value.trim() === RUNTIME_DEFAULTS[previousRuntime].installCommand) {
              installCommand.value = RUNTIME_DEFAULTS[selected.value].installCommand;
            }
            previousRuntime = selected.value;
            $('runtimeSetupTypes').querySelectorAll('.runtime-type-option').forEach((option) => {
              option.classList.toggle('selected', option.querySelector('input').checked);
            });
          });
        },
        preConfirm: () => {
          const runtime = $('runtimeSetupTypes').querySelector('input[name="runtimeSetupType"]:checked')?.value;
          const command = $('runtimeSetupCommand').value.trim();
          if (!runtime) {
            Swal.showValidationMessage('Choose a runtime type.');
            return false;
          }
          if (!command || command.length > 1000 || /[\0\r\n]/.test(command)) {
            Swal.showValidationMessage('Enter a single-line run command (up to 1,000 characters).');
            return false;
          }
          const cwd = $('runtimeSetupCwd').value.trim() || '.';
          if (cwd.length > 512 || /[\0\r\n]/.test(cwd)) {
            Swal.showValidationMessage('Enter a single-line working directory (up to 512 characters).');
            return false;
          }
          const installCommand = $('runtimeSetupInstallCommand').value.trim();
          if (installCommand.length > 1000 || /[\0\r\n]/.test(installCommand)) {
            Swal.showValidationMessage('Enter a single-line install command (up to 1,000 characters), or leave it blank to skip.');
            return false;
          }
          const interactiveInput = $('runtimeSetupInteractiveInput').checked === true;
          return { runtime, command, installCommand, cwd, interactiveInput };
        }
      });
      if (!result.isConfirmed || !result.value) return;
      localStorage.setItem(runtimeSetupStoreKey(), JSON.stringify(result.value));
    }

    $('runtimeStartBtn').addEventListener('click', () => {
      runRuntimeAction($('runtimeStartBtn').dataset.action === 'stop' ? 'stop' : 'start');
    });
    $('runtimeRestartBtn').addEventListener('click', () => runRuntimeAction('restart'));
    $('runtimeSetupBtn').addEventListener('click', showRuntimeSetup);
    $('runtimeClearBtn').addEventListener('click', async () => {
      const hostId = activeHostId;
      runtimeActionBusy = true;
      renderRuntimeState(latestRuntimeState);
      try {
        const data = await requestJson('/api/runtime/clear', jsonPost({}));
        if (!data.ok) throw new Error(data.message || 'Failed to clear runtime logs');
        try { localStorage.removeItem(runtimeLogStoreKey(hostId)); } catch (_) {}
        if (hostId !== activeHostId) return;
        lastRuntimeLogs = '';
        renderRuntimeState(data, hostId);
      } catch (error) {
        await notifyError('Clear failed', error.message);
      } finally {
        runtimeActionBusy = false;
        await loadRuntimeStatus();
      }
    });
    $('runtimeInputForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      const input = $('runtimeInput').value;
      if (!input) return;
      try {
        const data = await requestJson('/api/runtime/input', jsonPost({ input }));
        if (!data.ok) throw new Error(data.message || 'Runtime input rejected');
        $('runtimeInput').value = '';
        renderRuntimeState(data);
      } catch (error) {
        await notifyError('Runtime input failed', error.message);
      }
    });
    loadRuntimeStatus();
    setInterval(() => {
      if ($('panel-status')?.classList.contains('active')) loadRuntimeStatus();
    }, 1200);

    $('termClearBtn').onclick = () => {
      term?.clear();
      if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'clear' }));
    };

    function setVncStatus(text, state = 'idle') {
      $('vncStatusText').textContent = text;
      $('vncStatus').dataset.state = state;
    }

    function disconnectVnc() {
      if (!vncClient) return;
      const client = vncClient;
      vncClient = null;
      client.disconnect();
      $('vncScreen').classList.add('hidden');
      $('vncPlaceholder').classList.remove('hidden');
      $('vncDisconnectBtn').disabled = true;
      $('vncFullscreenBtn').disabled = true;
      $('vncConnectBtn').disabled = false;
      $('vncDesktopName').textContent = 'VNC forwarded over SSH to 127.0.0.1:' + $('vncPort').value + '.';
      setVncStatus('Not connected');
    }

    async function connectVnc() {
      if (vncClient) return;

      if (!sshHosts.length) {
        await notifyError('No SSH host', 'Add an SSH host in Settings before connecting to the desktop.');
        return;
      }

      const hostOptions = sshHosts.map((host) => ({
        value: host.id,
        label: hostTitle(host)
      }));
      const defaultHostId = sshHosts.some((h) => h.id === activeHostId) ? activeHostId : sshHosts[0].id;

      const pickedHostId = await pickFromList({
        title: 'Connect Remote Desktop — SSH Host',
        options: hostOptions,
        current: defaultHostId,
        emptyText: 'Add an SSH host in Settings before connecting to the desktop.'
      });
      if (!pickedHostId) return;

      let activeVncPorts;
      try {
        const data = await requestJson(`/api/vnc/ports?hostId=${encodeURIComponent(pickedHostId)}`);
        if (!data.ok) throw new Error(data.message || 'Failed to detect active VNC ports');
        activeVncPorts = Array.isArray(data.ports) ? data.ports : [];
      } catch (error) {
        await notifyError('Unable to detect VNC ports', error.message);
        return;
      }
      if (!activeVncPorts.length) {
        await notify({ icon: 'info', title: 'No active VNC ports', text: 'Start a VNC server on the selected SSH host, then try again.' });
        return;
      }
      const currentPort = String($('vncPort')?.value || '');
      const portOptions = activeVncPorts.map((port) => ({
        value: String(port),
        label: `VNC display ${port - 5900} · ${port}`
      }));
      const selectedPort = await pickFromList({
        title: 'Connect Remote Desktop — VNC Port',
        options: portOptions,
        current: currentPort,
        emptyText: 'No active VNC ports found.'
      });
      if (!selectedPort) return;
      const portNumber = Number(selectedPort);
      if (!activeVncPorts.includes(portNumber)) {
        await notifyError('Invalid VNC port', 'Port must be between 1 and 65535.');
        return;
      }

      $('vncPort').value = portNumber;

      const previousHostId = activeHostId;
      activeHostId = pickedHostId;
      let ticketData = null;
      try {
        const port = portNumber;
        const button = $('vncConnectBtn');
        setBusy(button, true, 'Connecting...');
        setVncStatus('Loading VNC client...', 'connecting');
        try {
          if (!noVncModulePromise) {
            noVncModulePromise = import('https://cdn.jsdelivr.net/gh/novnc/noVNC@v1.5.0/core/rfb.js')
              .then((module) => module.default)
              .catch((error) => {
                noVncModulePromise = null;
                throw error;
              });
          }
          const RFB = await noVncModulePromise;
          setVncStatus('Opening SSH tunnel...', 'connecting');
          ticketData = await requestJson('/api/vnc/ticket', jsonPost({ port }));
          if (!ticketData.ok) throw new Error(ticketData.message || 'Failed to create VNC tunnel');

          const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
          const client = new RFB(
            $('vncScreen'),
            `${protocol}://${location.host}/ws/vnc?ticket=${encodeURIComponent(ticketData.ticket)}`
          );
          vncClient = client;
          client.scaleViewport = true;
          client.resizeSession = true;
          client.showDotCursor = true;
          $('vncDisconnectBtn').disabled = false;

          client.addEventListener('connect', () => {
            if (vncClient !== client) return;
            $('vncPlaceholder').classList.add('hidden');
            $('vncScreen').classList.remove('hidden');
            $('vncFullscreenBtn').disabled = false;
            $('vncConnectBtn').disabled = true;
            $('vncDesktopName').textContent = 'VNC forwarded over SSH to 127.0.0.1:' + port + '.';
            setVncStatus('Desktop connected', 'connected');
          });
          client.addEventListener('credentialsrequired', async () => {
            let password = $('vncPassword').value;
            if (!password) {
              const result = await Swal.fire({
                title: 'VNC Password',
                input: 'password',
                inputPlaceholder: 'Enter VNC password',
                showCancelButton: true,
                confirmButtonText: 'Continue',
                cancelButtonText: 'Disconnect',
                background: '#19191e',
                color: '#f4f4f6',
                confirmButtonColor: '#b8b8b8'
              });
              if (!result.isConfirmed || !result.value) {
                client.disconnect();
                return;
              }
              password = result.value;
            }
            client.sendCredentials({ password });
          });
          client.addEventListener('desktopname', (event) => {
            if (vncClient === client && event.detail?.name) {
              $('vncDesktopName').textContent = event.detail.name + ' · 127.0.0.1:' + port;
            }
          });
          client.addEventListener('disconnect', (event) => {
            if (vncClient !== client) return;
            vncClient = null;
            $('vncScreen').classList.add('hidden');
            $('vncPlaceholder').classList.remove('hidden');
            $('vncDisconnectBtn').disabled = true;
            $('vncFullscreenBtn').disabled = true;
            $('vncConnectBtn').disabled = false;
            setVncStatus(event.detail?.clean ? 'Session ended' : 'Connection lost', event.detail?.clean ? 'idle' : 'error');
          });
          client.addEventListener('securityfailure', (event) => {
            if (vncClient === client) setVncStatus(event.detail?.reason || 'VNC authentication failed', 'error');
          });
        } catch (error) {
          const message = error.message && /dynamically imported module/i.test(error.message)
            ? 'Failed to load the VNC library from the CDN. Check your internet connection and try again.'
            : error.message || 'Failed to connect VNC';
          const sshDown = isSshNotConnected(message);
          setVncStatus(sshDown ? 'SSH not connected' : message, sshDown ? 'idle' : 'error');
          $('vncDisconnectBtn').disabled = true;
          $('vncFullscreenBtn').disabled = true;
          notifyError('Failed to connect desktop', message);
        } finally {
          setBusy(button, false);
          button.disabled = Boolean(vncClient);
        }
      } finally {
        activeHostId = previousHostId;
      }
    }

    $('vncConnectBtn').onclick = connectVnc;
    $('vncDisconnectBtn').onclick = disconnectVnc;
    $('vncPort').onkeydown = (event) => { if (event.key === 'Enter') connectVnc(); };
    $('vncFullscreenBtn').onclick = async () => {
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await $('vncViewport').requestFullscreen();
      } catch (_) {}
    };

    const ICONS = {
      'fa-file-image': ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg'],
      'fa-file-video': ['mp4', 'mov', 'mkv'],
      'fa-file-audio': ['mp3', 'wav'],
      'fa-file-zipper': ['zip', 'rar', '7z', 'tar', 'gz'],
      'fa-file-pdf': ['pdf'],
      'fa-file-word': ['doc', 'docx'],
      'fa-file-excel': ['xls', 'xlsx'],
      'fa-file-code': ['js', 'ts', 'json', 'html', 'css', 'py', 'sh', 'yml', 'yaml'],
      'fa-file-lines': ['md', 'txt', 'log']
    };
    const LANGUAGES = { js: 'javascript', ts: 'typescript', json: 'json', html: 'xml', css: 'css', py: 'python', sh: 'bash', yml: 'yaml', yaml: 'yaml', md: 'markdown', sql: 'sql', php: 'php', rb: 'ruby', go: 'go', rs: 'rust', java: 'java', c: 'c', cpp: 'cpp', h: 'c', hpp: 'cpp', xml: 'xml', env: 'bash', txt: 'plaintext', log: 'plaintext' };

    const extOf = (name = '') => (name.split('.').pop() || '').toLowerCase();
    const isImage = (name) => ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'ico'].includes(extOf(name));
    const isVideo = (name) => ['mp4', 'webm', 'ogg', 'mov', 'mkv'].includes(extOf(name));
    const isAudio = (name) => ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac'].includes(extOf(name));
    const isMarkdown = (name) => ['md', 'markdown'].includes(extOf(name));
    const isArchive = (name) => /\.(zip|tar|tar\.gz|tgz|tar\.bz2|tbz2|tar\.xz|txz)$/i.test(String(name || ''));
    const downloadUrl = (path, hostId = activeHostId) => withHost('/api/files/download?path=' + encodeURIComponent(path), hostId);

    function archiveFolderName(name) {
      return String(name || '').replace(/\.(zip|tar\.gz|tgz|tar\.bz2|tbz2|tar\.xz|txz|tar)$/i, '') || (name || 'extracted');
    }

    function normalizeArchiveNameForUi(name, extension) {
      const base = String(name || '').replace(/\.(zip|tar\.gz|tgz|tar|tar\.bz2|tbz2|tar\.xz|txz)$/i, '') || 'archive';
      return base + extension;
    }

    function fileIcon(name, isDir) {
      if (isDir) return 'fa-folder';
      const ext = extOf(name);
      return Object.keys(ICONS).find((icon) => ICONS[icon].includes(ext)) || 'fa-file';
    }

    function fmtSize(bytes) {
      if (bytes == null || Number.isNaN(Number(bytes))) return '-';
      const units = ['B', 'KB', 'MB', 'GB', 'TB'];
      let value = Number(bytes);
      let index = 0;
      while (value >= 1024 && index < units.length - 1) {
        value /= 1024;
        index++;
      }
      return `${index === 0 ? value : value.toFixed(1)} ${units[index]}`;
    }

    const fmTasks = $('fmTasks');

    function fmtSpeed(bytesPerSec) {
      return `${fmtSize(bytesPerSec)}/s`;
    }

    function createFmTask(kind, name) {
      const id = `fm_task_${Date.now()}_${Math.random().toString(16).slice(2)}`;
      const el = document.createElement('div');
      el.className = 'fm-task is-running';
      el.dataset.id = id;
      el.innerHTML = `
        <div class="fm-task-head">
          <span class="fm-task-name"></span>
          <span class="fm-task-status"></span>
        </div>
        <div class="fm-task-bar"><div class="fm-task-fill"></div></div>
        <div class="fm-task-meta"></div>
      `;
      const nameEl = el.querySelector('.fm-task-name');
      const statusEl = el.querySelector('.fm-task-status');
      const fillEl = el.querySelector('.fm-task-fill');
      const metaEl = el.querySelector('.fm-task-meta');
      nameEl.textContent = `${kind === 'upload' ? 'Upload' : kind === 'delete' ? 'Delete' : kind === 'compress' ? 'Compress' : kind === 'extract' ? 'Extract' : kind}: ${name}`;
      fmTasks.appendChild(el);
      fmTasks.classList.remove('hidden');
      return {
        kind,
        name,
        el,
        statusEl,
        fillEl,
        metaEl,
        startedAt: Date.now(),
        loaded: 0,
        total: 0
      };
    }

    function setFmTaskProgress(task, percent, statusText, metaText, kindClass = 'is-running') {
      task.el.className = 'fm-task ' + kindClass;
      if (percent != null && percent >= 0) task.fillEl.style.width = `${Math.min(100, Math.max(0, percent))}%`;
      if (statusText != null) task.statusEl.textContent = statusText;
      if (metaText != null) task.metaEl.textContent = metaText;
    }

    function updateFmTaskFromJob(task, job) {
      const percent = job.total > 0 ? Math.min(100, Math.round((job.processed / job.total) * 100)) : (job.status === 'done' ? 100 : null);
      const meta = job.total >= 0
        ? `${job.processed} / ${job.total} items${job.current ? `  ·  ${job.current}` : ''}`
        : (job.current || job.message || (job.status === 'running' ? 'Working...' : ''));
      if (job.status === 'done') setFmTaskProgress(task, 100, 'Done', meta, 'is-done');
      else if (job.status === 'error') setFmTaskProgress(task, 100, 'Failed', job.error || job.message || 'Failed', 'is-error');
      else setFmTaskProgress(task, percent, percent == null ? 'Working...' : `${percent}%`, meta, percent == null ? 'is-indeterminate' : 'is-running');
    }

    function completeFmTask(task, statusText, metaText) {
      setFmTaskProgress(task, 100, statusText || 'Done', metaText || '', 'is-done');
      setTimeout(() => removeFmTask(task), 2600);
    }

    function failFmTask(task, message) {
      setFmTaskProgress(task, 100, 'Failed', message || 'Failed', 'is-error');
      setTimeout(() => removeFmTask(task), 6000);
    }

    function removeFmTask(task) {
      if (task.el.parentNode) task.el.remove();
      if (!fmTasks.children.length) fmTasks.classList.add('hidden');
    }

    function watchFmJob(jobId, task) {
      return new Promise((resolve, reject) => {
        const url = `/api/files/jobs/${encodeURIComponent(jobId)}/events`;
        const source = new EventSource(url);
        let settled = false;
        source.onmessage = (event) => {
          let job;
          try { job = JSON.parse(event.data); } catch (_) { return; }
          updateFmTaskFromJob(task, job);
          if (job.status === 'done') {
            settled = true;
            source.close();
            resolve(job);
          } else if (job.status === 'error') {
            settled = true;
            source.close();
            reject(new Error(job.error || 'Operation failed'));
          }
        };
        source.onerror = () => {
          if (settled) return;
          source.close();
          requestJson(`/api/files/jobs/${encodeURIComponent(jobId)}`)
            .then((data) => {
              if (!data.ok) throw new Error(data.message || 'Job status unavailable');
              const job = data.job;
              updateFmTaskFromJob(task, job);
              if (job.status === 'done') resolve(job);
              else if (job.status === 'error') reject(new Error(job.error || 'Operation failed'));
              else reject(new Error('Lost progress connection'));
            })
            .catch((error) => reject(error));
        };
      });
    }

    function uploadFileWithProgress(file, onProgress, hostId = activeHostId, dirPath = currentPath) {
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        const form = new FormData();
        form.append('file', file);
        xhr.open('POST', withHost('/api/files/upload?path=' + encodeURIComponent(dirPath), hostId));
        xhr.upload.onprogress = (event) => onProgress(event.loaded, event.total || file.size || 0);
        xhr.onload = () => {
          const contentType = xhr.getResponseHeader('content-type') || '';
          if (!/json/i.test(contentType)) {
            reject(new Error(`The server returned a non-JSON response (HTTP ${xhr.status}).`));
            return;
          }
          try { resolve(JSON.parse(xhr.responseText)); } catch (error) { reject(error); }
        };
        xhr.onerror = () => reject(new Error('Network error during upload'));
        xhr.onabort = () => reject(new Error('Upload cancelled'));
        xhr.send(form);
      });
    }

    function parentPath(path) {
      if (!path || path === '.' || path === '/') return path || '.';
      const parts = path.replace(/\/+$/, '').split('/');
      parts.pop();
      if (!parts.length) return '.';
      if (parts.length === 1 && parts[0] === '') return '/';
      return parts.join('/');
    }

    const joinPath = (base, name) => (!base || base === '.' ? name : base.replace(/\/+$/, '') + '/' + name);
    const targetPath = (folder, source) => (folder === '.' ? '' : folder.replace(/\/+$/, '') + '/') + source.split('/').pop();

    let selected = null;
    let filesLoadToken = 0;

    function clearSelection() {
      selected = null;
      document.querySelectorAll('.fm-item.selected').forEach((item) => item.classList.remove('selected'));
      $('fmActionBar').classList.add('hidden');
    }

    function syncFilesForActiveHost() {
      filesLoadToken += 1;
      closeFileModal();
      closeMoveModal();
      clearSelection();
      dragSource = null;
      currentPath = readStoredFilePath(activeHostId) || '.';
      const pathInput = $('pathInput');
      if (pathInput) pathInput.value = currentPath;
      const body = $('filesBody');
      if (body) body.innerHTML = '<div class="fm-empty">Loading...</div>';
    }

    function fileItem({ path, name, isDir, isUp, meta, icon }) {
      return `<div class="fm-item ${isDir ? 'is-dir' : 'is-file'}" role="button" tabindex="0" data-path="${esc(path)}" data-name="${esc(name)}" data-dir="${isDir}" ${isUp ? 'data-up="true"' : 'draggable="true"'}>
        <div class="fm-icon"><i class="fa-solid ${icon}"></i></div>
        <div class="fm-name" title="${esc(name)}">${esc(name)}</div>
        <div class="fm-meta">${esc(meta)}</div>
      </div>`;
    }

    async function loadFiles(path, options = {}) {
      const hostId = options.hostId !== undefined ? options.hostId : activeHostId;
      const requestToken = ++filesLoadToken;
      currentPath = path || readStoredFilePath(hostId) || '.';
      if (hostId === activeHostId) $('pathInput').value = currentPath;
      clearSelection();
      try {
        const data = await requestJson('/api/files?path=' + encodeURIComponent(currentPath), undefined, hostId);
        if (requestToken !== filesLoadToken || hostId !== activeHostId) return;
        if (!data.ok) throw new Error(data.message || 'Failed');
        currentPath = data.path || currentPath;
        persistFilePath(currentPath, hostId);
        $('pathInput').value = currentPath;
        const items = [];
        if (currentPath !== '/' && currentPath !== '.') {
          items.push(fileItem({ path: parentPath(currentPath), name: '..', isDir: true, isUp: true, meta: 'Folder', icon: 'fa-turn-up' }));
        }
        data.items.forEach((item) => {
          items.push(fileItem({
            path: joinPath(currentPath, item.name),
            name: item.name,
            isDir: Boolean(item.isDirectory),
            isUp: false,
            meta: item.isDirectory ? 'Folder' : fmtSize(item.size),
            icon: fileIcon(item.name, item.isDirectory)
          }));
        });
        $('filesBody').innerHTML = items.join('') || '<div class="fm-empty">Empty folder</div>';
      } catch (e) {
        if (requestToken !== filesLoadToken || hostId !== activeHostId) return;
        $('filesBody').innerHTML = `<div class="fm-empty">Error: ${esc(e.message)}</div>`;
      }
    }

    async function reloadFilesForHost(hostId) {
      if (hostId !== activeHostId) return;
      await loadFiles(currentPath, { hostId });
    }

    function selectItem(element) {
      clearSelection();
      element.classList.add('selected');
      if (element.dataset.up) return;
      const { path, name, dir } = element.dataset;
      const isDir = dir === 'true';
      selected = { path, name, isDir };
      $('fmActionBar').classList.remove('hidden');
      $('fmSelName').textContent = name;
      $('fmSelIcon').className = 'fa-solid ' + fileIcon(name, isDir);
      $('fmOpenBtn').innerHTML = `<i class="fa-solid ${isDir ? 'fa-folder-open' : 'fa-file-lines'}"></i> Open`;
      const download = $('fmDownloadBtn');
      download.classList.toggle('hidden', isDir);
      download.href = isDir ? '#' : downloadUrl(path);
      $('fmExtractBtn').classList.toggle('hidden', !isArchive(name));
    }

    function openItem(element) {
      const { path, name, dir } = element.dataset;
      if (dir === 'true') loadFiles(path);
      else openFile(path, name);
    }

    const filesBody = $('filesBody');
    let dragSource = null;

    filesBody.addEventListener('click', (e) => {
      const item = e.target.closest('.fm-item');
      if (!item) return clearSelection();
      if (touchQuery.matches && (item.dataset.up || item.classList.contains('selected'))) return openItem(item);
      selectItem(item);
    });
    filesBody.addEventListener('dblclick', (e) => {
      const item = e.target.closest('.fm-item');
      if (item && !touchQuery.matches) openItem(item);
    });
    filesBody.addEventListener('keydown', (e) => {
      const item = e.target.closest('.fm-item');
      if (!item || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      if (e.key === 'Enter') openItem(item);
      else selectItem(item);
    });
    filesBody.addEventListener('dragstart', (e) => {
      const item = e.target.closest('.fm-item');
      if (!item) return;
      dragSource = item.dataset.path;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', dragSource);
    });
    filesBody.addEventListener('dragend', () => { dragSource = null; });
    filesBody.addEventListener('dragover', (e) => {
      const folder = e.target.closest('.fm-item.is-dir');
      if (!folder) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      folder.classList.add('drag-over');
    });
    filesBody.addEventListener('dragleave', (e) => {
      const folder = e.target.closest('.fm-item.is-dir');
      if (folder && !folder.contains(e.relatedTarget)) folder.classList.remove('drag-over');
    });
    filesBody.addEventListener('drop', async (e) => {
      const folder = e.target.closest('.fm-item.is-dir');
      if (!folder) return;
      e.preventDefault();
      folder.classList.remove('drag-over');
      const from = dragSource || e.dataTransfer.getData('text/plain');
      const target = folder.dataset.path;
      dragSource = null;
      if (!from || from === target) return;
      const to = targetPath(target, from);
      if (to !== from) await fileAction('/api/files/rename', { from, to });
    });

    async function fileAction(url, body, errorTitle = 'Failed', hostId = activeHostId) {
      try {
        const data = await requestJson(url, jsonPost(body), hostId);
        if (!data.ok) throw new Error(data.message || errorTitle);
        await reloadFilesForHost(hostId);
        return true;
      } catch (e) {
        if (hostId === activeHostId) notifyError(errorTitle, e.message);
        return false;
      }
    }

    async function mkdir() {
      const hostId = activeHostId;
      const dirPath = currentPath;
      const result = await notify({ title: 'New folder', input: 'text', inputPlaceholder: 'Folder name', showCancelButton: true });
      if (!result.isConfirmed || !result.value) return;
      await fileAction('/api/files/mkdir', { path: joinPath(dirPath, result.value) }, 'Failed', hostId);
    }

    async function deleteItem({ path }) {
      const hostId = activeHostId;
      const result = await notify({ icon: 'warning', title: 'Delete item?', text: path, showCancelButton: true, confirmButtonText: 'Delete', confirmButtonColor: '#e11d48' });
      if (!result.isConfirmed) return;
      const task = createFmTask('delete', path);
      setFmTaskProgress(task, null, 'Starting...', 'Preparing deletion...', 'is-indeterminate');
      try {
        const data = await requestJson('/api/files/delete', jsonPost({ path, recursive: true }), hostId);
        if (!data.ok) throw new Error(data.message || 'Failed to delete');
        const job = await watchFmJob(data.jobId, task);
        completeFmTask(task, 'Deleted', job.result?.removed ? `${job.result.removed} items removed` : 'Deleted');
        await reloadFilesForHost(hostId);
        if (hostId === activeHostId) notify({ icon: 'success', title: 'Deleted', text: job.result?.path || path, timer: 1500, showConfirmButton: false });
      } catch (error) {
        failFmTask(task, error.message);
        notifyError('Failed to delete', error.message);
      }
    }

    async function compressItem({ name }) {
      const hostId = activeHostId;
      const dirPath = currentPath;
      const formatResult = await notify({
        title: 'Compress',
        text: name,
        input: 'select',
        inputOptions: { zip: 'ZIP (.zip)', 'tar.gz': 'TAR.GZ (.tar.gz)' },
        inputValue: 'zip',
        showCancelButton: true,
        confirmButtonText: 'Continue'
      });
      if (!formatResult.isConfirmed) return;
      const format = formatResult.value;
      const extension = format === 'zip' ? '.zip' : '.tar.gz';
      const nameResult = await notify({
        title: 'Archive name',
        text: `Creates ${esc(normalizeArchiveNameForUi(name + extension, extension))} in ${esc(dirPath)}.`,
        input: 'text',
        inputValue: normalizeArchiveNameForUi(name + extension, extension),
        showCancelButton: true,
        confirmButtonText: 'Compress'
      });
      if (!nameResult.isConfirmed || !nameResult.value) return;
      const task = createFmTask('compress', nameResult.value);
      setFmTaskProgress(task, null, 'Working...', 'Compressing...', 'is-indeterminate');
      try {
        const data = await requestJson('/api/files/compress', jsonPost({ dir: dirPath, name, format, archiveName: nameResult.value }), hostId);
        if (!data.ok) throw new Error(data.message || 'Failed to compress');
        const job = await watchFmJob(data.jobId, task);
        completeFmTask(task, 'Compressed', job.result?.path || data.path);
        await reloadFilesForHost(hostId);
        if (hostId === activeHostId) notify({ icon: 'success', title: 'Compressed', text: job.result?.path || data.path, timer: 1500, showConfirmButton: false });
      } catch (error) {
        failFmTask(task, error.message);
        notifyError('Failed to compress', error.message);
      }
    }

    async function extractItem({ name }) {
      const hostId = activeHostId;
      const dirPath = currentPath;
      const destResult = await notify({
        title: 'Extract archive',
        text: `Extracts ${esc(name)} into a folder in ${esc(dirPath)}.`,
        input: 'text',
        inputValue: archiveFolderName(name),
        showCancelButton: true,
        confirmButtonText: 'Extract'
      });
      if (!destResult.isConfirmed || !destResult.value) return;
      const task = createFmTask('extract', name);
      setFmTaskProgress(task, null, 'Working...', `Extracting into ${destResult.value} folder...`, 'is-indeterminate');
      try {
        const data = await requestJson('/api/files/extract', jsonPost({ dir: dirPath, name, dest: destResult.value }), hostId);
        if (!data.ok) throw new Error(data.message || 'Failed to extract');
        const job = await watchFmJob(data.jobId, task);
        completeFmTask(task, 'Extracted', job.result?.path || data.path);
        await reloadFilesForHost(hostId);
        if (hostId === activeHostId) notify({ icon: 'success', title: 'Extracted', text: job.result?.path || data.path, timer: 1500, showConfirmButton: false });
      } catch (error) {
        failFmTask(task, error.message);
        notifyError('Failed to extract', error.message);
      }
    }

    async function renameItem({ path }) {
      const hostId = activeHostId;
      const result = await notify({ title: 'Rename', input: 'text', inputValue: path, showCancelButton: true });
      if (!result.isConfirmed || !result.value || result.value === path) return;
      await fileAction('/api/files/rename', { from: path, to: result.value }, 'Failed', hostId);
    }

    async function uploadFile(file, hostId = activeHostId, dirPath = currentPath) {
      if (!file) return;
      const task = createFmTask('upload', file.name);
      setFmTaskProgress(task, 0, '0%', `${fmtSize(0)} / ${fmtSize(file.size)}`);
      try {
        const data = await uploadFileWithProgress(file, (loaded, total) => {
          task.loaded = loaded;
          task.total = total;
          const percent = total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : 0;
          const elapsed = Date.now() - task.startedAt;
          const speed = elapsed > 250 ? Math.round((loaded / 1000) / (elapsed / 1000)) : 0;
          setFmTaskProgress(task, percent, `${percent}%`, `${fmtSize(loaded)} / ${fmtSize(total)}${speed ? `  ·  ${fmtSpeed(speed)}` : ''}`);
        }, hostId, dirPath);
        if (!data.ok) throw new Error(data.message || 'Upload failed');
        setFmTaskProgress(task, 100, 'Saving...', 'Writing file to server...');
        completeFmTask(task, 'Uploaded', data.path);
        await reloadFilesForHost(hostId);
      } catch (error) {
        failFmTask(task, error.message);
        notifyError('Upload failed', error.message);
      }
    }

    async function uploadFiles(files) {
      if (!files.length) return;
      const hostId = activeHostId;
      const dirPath = currentPath;
      $('uploadInput').disabled = true;
      $('uploadLabel').textContent = files.length > 1 ? `Uploading ${files.length} files...` : 'Uploading...';
      for (const file of files) await uploadFile(file, hostId, dirPath);
      $('uploadLabel').textContent = 'Upload';
      $('uploadInput').disabled = false;
    }

    $('fmOpenBtn').onclick = () => {
      if (!selected) return;
      if (selected.isDir) loadFiles(selected.path);
      else openFile(selected.path, selected.name);
    };
    $('fmMoveBtn').onclick = () => selected && openMoveModal(selected.path);
    $('fmRenameBtn').onclick = () => selected && renameItem(selected);
    $('fmCompressBtn').onclick = () => selected && compressItem(selected);
    $('fmExtractBtn').onclick = () => selected && isArchive(selected.name) && extractItem(selected);
    $('fmDeleteBtn').onclick = () => selected && deleteItem(selected);
    $('goBtn').onclick = () => loadFiles($('pathInput').value || '.');
    $('upBtn').onclick = () => loadFiles(parentPath(currentPath));
    $('refreshFilesBtn').onclick = () => loadFiles(currentPath);
    $('mkdirBtn').onclick = mkdir;
    $('uploadInput').onchange = (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      uploadFiles(files);
    };
    $('pathInput').onkeydown = (e) => { if (e.key === 'Enter') loadFiles($('pathInput').value); };

    let currentFilePath = null;
    let currentFileContent = '';

    function setModalButtons(...visible) {
      ['Preview', 'Code', 'Edit', 'Save', 'Cancel'].forEach((name) => {
        $(`modal${name}Btn`).classList.toggle('hidden', !visible.includes(name));
      });
    }

    function closeFileModal() {
      $('fileModal').classList.add('hidden');
      $('modalBody').innerHTML = '';
      setModalButtons();
      currentFilePath = null;
      currentFileContent = '';
    }

    function showMarkdownPreview(content) {
      const html = window.marked?.parse ? window.marked.parse(content) : esc(content);
      $('modalBody').innerHTML = `<div class="md-preview">${html}</div>`;
      setModalButtons('Code', 'Edit');
    }

    function showCodeView(name, content) {
      const code = document.createElement('code');
      code.className = 'language-' + (LANGUAGES[extOf(name)] || 'plaintext');
      code.textContent = content;
      const pre = document.createElement('pre');
      pre.appendChild(code);
      $('modalBody').replaceChildren(pre);
      window.hljs?.highlightElement(code);
      if (isMarkdown(name)) setModalButtons('Preview', 'Edit');
      else setModalButtons('Edit');
    }

    function showFileView(name, content) {
      if (isMarkdown(name)) showMarkdownPreview(content);
      else showCodeView(name, content);
    }

    function showFileEditor(content) {
      $('modalBody').innerHTML = '<textarea id="fileEditor" class="modal-editor" spellcheck="false" autocapitalize="off"></textarea>';
      $('fileEditor').value = content;
      setModalButtons('Save', 'Cancel');
    }

    async function openFile(path, name) {
      const hostId = activeHostId;
      currentFilePath = path;
      $('modalFileName').textContent = name;
      $('fileModal').classList.remove('hidden');
      setModalButtons();
      const source = esc(downloadUrl(path, hostId));
      const media = isImage(name) ? `<img src="${source}" alt="${esc(name)}">`
        : isVideo(name) ? `<video src="${source}" controls autoplay playsinline></video>`
        : isAudio(name) ? `<audio src="${source}" controls autoplay></audio>`
        : '';
      if (media) {
        $('modalBody').innerHTML = `<div class="modal-media">${media}</div>`;
        return;
      }
      $('modalBody').innerHTML = '<div class="modal-note">Loading...</div>';
      try {
        const data = await requestJson('/api/files/read?path=' + encodeURIComponent(path), undefined, hostId);
        if (!data.ok) throw new Error(data.message || 'Failed to read file');
        if (currentFilePath !== path || hostId !== activeHostId) return;
        currentFileContent = data.content || '';
        showFileView(name, currentFileContent);
      } catch (e) {
        if (currentFilePath === path && hostId === activeHostId) $('modalBody').innerHTML = `<div class="modal-note is-error">Error: ${esc(e.message)}</div>`;
      }
    }

    $('modalPreviewBtn').onclick = () => showMarkdownPreview(currentFileContent);
    $('modalCodeBtn').onclick = () => showCodeView($('modalFileName').textContent, currentFileContent);
    $('modalEditBtn').onclick = () => showFileEditor(currentFileContent);
    $('modalCancelBtn').onclick = () => showFileView($('modalFileName').textContent, currentFileContent);
    $('modalSaveBtn').onclick = async () => {
      const content = $('fileEditor')?.value ?? currentFileContent;
      const path = currentFilePath;
      const hostId = activeHostId;
      $('modalSaveBtn').disabled = true;
      try {
        const data = await requestJson('/api/files/save', jsonPost({ path, content }), hostId);
        if (!data.ok) throw new Error(data.message || 'Failed to save');
        if (currentFilePath !== path || hostId !== activeHostId) return;
        currentFileContent = content;
        showFileView($('modalFileName').textContent, currentFileContent);
      } catch (e) {
        if (hostId === activeHostId) notifyError('Failed to save', e.message);
      } finally {
        $('modalSaveBtn').disabled = false;
      }
    };

    let moveSourcePath = null;
    let moveCurrentPath = '.';
    let moveLoadToken = 0;

    function closeMoveModal() {
      $('moveModal').classList.add('hidden');
      moveSourcePath = null;
      moveLoadToken += 1;
    }

    function moveRow(path, label, icon) {
      return `<button type="button" class="move-item" data-path="${esc(path)}"><i class="fa-solid ${icon}"></i><span>${esc(label)}</span></button>`;
    }

    async function loadMoveDir(path) {
      const hostId = activeHostId;
      const requestToken = ++moveLoadToken;
      moveCurrentPath = path || moveCurrentPath || '.';
      $('movePathInput').value = moveCurrentPath;
      $('moveList').innerHTML = '<div class="move-item disabled">Loading...</div>';
      try {
        const data = await requestJson('/api/files?path=' + encodeURIComponent(moveCurrentPath), undefined, hostId);
        if (requestToken !== moveLoadToken || hostId !== activeHostId) return;
        if (!data.ok) throw new Error(data.message || 'Failed');
        moveCurrentPath = data.path;
        $('movePathInput').value = moveCurrentPath;
        const rows = [];
        if (moveCurrentPath !== '/' && moveCurrentPath !== '.') rows.push(moveRow(parentPath(moveCurrentPath), '..', 'fa-turn-up'));
        (data.items || [])
          .filter((item) => item.isDirectory)
          .forEach((item) => rows.push(moveRow(joinPath(moveCurrentPath, item.name), item.name, 'fa-folder')));
        $('moveList').innerHTML = rows.join('') || '<div class="move-item disabled">No folders</div>';
      } catch (e) {
        if (requestToken !== moveLoadToken || hostId !== activeHostId) return;
        $('moveList').innerHTML = `<div class="move-item disabled">Error: ${esc(e.message)}</div>`;
      }
    }

    function openMoveModal(from) {
      moveSourcePath = from;
      $('moveSource').textContent = 'Sumber: ' + from;
      $('moveModal').classList.remove('hidden');
      loadMoveDir(currentPath || '.');
    }

    $('moveList').addEventListener('click', (e) => {
      const row = e.target.closest('button.move-item');
      if (row) loadMoveDir(row.dataset.path);
    });
    $('moveGoBtn').onclick = () => loadMoveDir($('movePathInput').value || '.');
    $('moveUpBtn').onclick = () => loadMoveDir(parentPath(moveCurrentPath));
    $('movePathInput').onkeydown = (e) => { if (e.key === 'Enter') loadMoveDir($('movePathInput').value); };
    $('moveHereBtn').onclick = async () => {
      if (!moveSourcePath) return;
      const hostId = activeHostId;
      const to = targetPath(moveCurrentPath, moveSourcePath);
      if (to === moveSourcePath) return notify({ icon: 'info', title: 'Same location' });
      if (await fileAction('/api/files/rename', { from: moveSourcePath, to }, 'Failed to move', hostId)) closeMoveModal();
    };

    document.querySelectorAll('[data-close]').forEach((element) => {
      element.onclick = () => (element.dataset.close === 'file' ? closeFileModal() : closeMoveModal());
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      closeFileModal();
      closeMoveModal();
    });

    let allPorts = [];
    let portsLastData = null;
    let portsMeta = { publicIp: '', filterMode: 'all', shellPid: null, tunnelTools: {}, scope: 'all', hostId: '' };

    function renderPortHostSelect() {
      const select = $('portsHostSelect');
      if (!select) return;
      const current = select.value || activeHostId || '';
      if (!sshHosts.length) {
        select.value = '';
        select.disabled = true;

        const triggerLabel = $('portsHostSelect').querySelector('.host-pick-value');
        if (triggerLabel) triggerLabel.textContent = 'No SSH host';
        return;
      }
      select.disabled = false;
      const hostOptions = sshHosts.map((host) => ({
        value: host.id,
        label: hostTitle(host)
      }));
      const wanted = hostOptions.some((h) => h.value === current) ? current : (activeHostId || sshHosts[0].id);
      select.value = wanted;

      const triggerLabel = $('portsHostSelect').querySelector('.host-pick-value');
      if (triggerLabel) triggerLabel.textContent = wanted ? hostTitle(hostById(wanted)) : 'Select host';

      select.dataset.pickOptions = JSON.stringify(hostOptions);
    }

    $('portsHostSelect')?.addEventListener('click', async () => {
      if ($('portsHostSelect').disabled) return;
      const optionsRaw = $('portsHostSelect').dataset.pickOptions;
      const options = optionsRaw ? JSON.parse(optionsRaw) : sshHosts.map((host) => ({ value: host.id, label: hostTitle(host) }));
      const current = $('portsHostSelect').value || activeHostId || '';
      const picked = await pickFromList({
        title: 'Pilih host SSH',
        options,
        current,
        emptyText: 'No SSH host yet.'
      });
      if (picked) {
        $('portsHostSelect').value = picked;
        renderPortHostSelect();
        loadPorts(picked);
      }
    });

    function portsEmpty(icon, text) {
      return `<div class="ports-empty"><i class="fa-solid ${icon}"></i><span>${esc(text)}</span></div>`;
    }

    function renderPorts(data) {
      const search = ($('portsSearch')?.value || '').trim();
      const list = allPorts.filter((port) => !search || String(port.port || '').includes(search));

      const cards = list.map((port) => {
        const href = port.publicUrl || port.url || '';
        const portText = esc(String(port.port || '-'));
        const badge = port.exposed
          ? `<span class="port-via" title="Tunnel"><i class="fa-solid fa-cloud"></i></span>`
          : '';
        const link = href
          ? `<div class="port-link">
              <a class="port-url" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="${esc(href)}">${esc(href)}</a>
              <button aria-label="Copy link for port ${portText}" class="ports-icon-btn" data-copy="${esc(href)}" title="Copy link" type="button"><i class="fa-regular fa-copy"></i></button>
              <a aria-label="Open link for port ${portText}" class="ports-icon-btn" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="Open link"><i class="fa-solid fa-arrow-up-right-from-square"></i></a>
            </div>`
          : '<span class="muted">-</span>';
        const stopBtn = port.localProject
          ? '<button class="btn btn-sm" data-stop-project-tunnel type="button"><i class="fa-solid fa-link-slash"></i> Disconnect project</button>'
          : port.tunnel
            ? `<button class="btn btn-sm" data-stop-tunnel="${portText}" type="button"><i class="fa-solid fa-circle-stop"></i> Stop tunnel</button>`
            : '';
        const removeBtn = port.exposed && !port.localProject
          ? `<button class="btn btn-sm btn-danger" data-remove-port="${portText}" type="button"><i class="fa-solid fa-trash"></i> Delete</button>`
          : '';
        const foot = stopBtn || removeBtn ? `<div class="port-foot">${stopBtn}${removeBtn}</div>` : '';

        return `<article class="port-card">
          <div class="port-top">
            <div class="port-id">
              <span class="port-num">${portText}</span>
              <span class="port-proto">${esc(port.proto || '-')}</span>
            </div>
            ${badge}
          </div>
          <dl class="port-rows">
            <div class="port-row"><dt>Host</dt><dd>${esc(port.host || port.local || '-')}</dd></div>
            <div class="port-row"><dt>Link</dt><dd>${link}</dd></div>
            <div class="port-row"><dt>Process</dt><dd class="muted">${esc(port.process || '-')}</dd></div>
          </dl>
          ${foot}
        </article>`;
      }).join('');

      $('portsBody').innerHTML = cards || portsEmpty(
        'fa-network-wired',
        search ? `No ports match "${search}".` : (data?.message || 'No ports are running.')
      );

      const mode = portsMeta.scope === 'all'
        ? 'all remote sessions'
        : portsMeta.filterMode === 'session'
          ? `terminal session · PID ${portsMeta.shellPid}`
          : 'all processes · terminal session not active';
      const countText = search ? `${list.length} of ${allPorts.length} ports` : `${allPorts.length} ports`;
      const hostLabel = portsMeta.hostId
        ? (() => { const h = hostById(portsMeta.hostId); return h ? hostTitle(h) : ''; })()
        : '';
      $('portsStatus').textContent = data?.message || `${countText} · ${mode}${hostLabel ? ' · ' + hostLabel : ''}`;
    }

    async function loadPorts(hostId) {
      const refreshButton = $('refreshPortsBtn');
      $('portsStatus').textContent = 'Loading...';
      $('portsBody').innerHTML = portsEmpty('fa-spinner fa-spin', 'Loading...');
      if (refreshButton) setBusy(refreshButton, true, 'Refreshing...');
      try {

        const url = hostId
          ? `/api/ports?scope=all&hostId=${encodeURIComponent(hostId)}`
          : '/api/ports?scope=all';
        const data = await requestJson(url);
        if (!data.ok) throw new Error(data.message || 'Failed to load ports');
        allPorts = data.ports || [];
        portsLastData = data;
        portsMeta = {
          publicIp: data.publicIp || '',
          filterMode: data.filterMode || 'all',
          shellPid: data.shellPid || null,
          tunnelTools: data.tunnelTools || {},
          scope: data.scope || 'all',
          hostId: data.hostId || hostId || ''
        };
        renderPorts(data);
      } catch (e) {
        allPorts = [];
        portsLastData = null;
        $('portsBody').innerHTML = portsEmpty('fa-triangle-exclamation', 'Error: ' + e.message);
        $('portsStatus').textContent = 'Error';
      } finally {
        if (refreshButton) setBusy(refreshButton, false);
      }
    }

    $('refreshPortsBtn').onclick = () => loadPorts($('portsHostSelect')?.value || undefined);

    const portsSearchInput = $('portsSearch');
    if (portsSearchInput) {
      portsSearchInput.addEventListener('input', () => renderPorts(portsLastData || {}));
    }

    $('portsBody').addEventListener('click', async (e) => {
      const button = e.target.closest('[data-stop-project-tunnel]');
      if (!button) return;
      setBusy(button, true, 'Disconnecting...');
      try {
        const data = await requestJson('/api/ngrok/project/disconnect', { method: 'POST' });
        if (!data.ok) throw new Error(data.message || 'Failed to disconnect Ngrok');
        await loadProjectNgrokStatus();
        await loadPorts();
        await notify({ icon: 'success', title: 'Project tunnel disconnected', text: data.message, timer: 1600, showConfirmButton: false });
      } catch (error) {
        await notifyError('Failed to disconnect Ngrok', error.message);
      }
    });

    $('addPortBtn').onclick = async () => {
      const tools = portsMeta.tunnelTools || {};
      const remoteTokenReady = Boolean(tools.ngrokToken);
      const { value, dismiss } = await Swal.fire({
        title: 'Add Port',
        html: `
          <div class="addport-form">
            <div class="addport-field">
              <div class="addport-field-head"><label class="addport-label" for="swalPortInput">Service port</label><span class="addport-range">TCP · 1-65535</span></div>
              <div class="addport-port-input"><i class="fa-solid fa-plug"></i><input id="swalPortInput" type="number" min="1" max="65535" placeholder="e.g. 8000" inputmode="numeric" autofocus></div>
            </div>
            <div class="addport-field">
              <div class="addport-field-head"><label class="addport-label" for="swalNgrokTokenInput">Ngrok Authtoken</label><span class="addport-range">Optional</span></div>
              <input autocomplete="new-password" class="swal2-input addport-input" id="swalNgrokTokenInput" type="password" placeholder="AUTH">
            </div>
          </div>`,
        background: '#19191e',
        color: '#f4f4f6',
        confirmButtonColor: '#b8b8b8',
        customClass: {
          popup: 'addport-popup',
          title: 'addport-swal-title',
          htmlContainer: 'addport-swal-html',
          actions: 'addport-swal-actions'
        },
        confirmButtonText: 'Add',
        showCancelButton: true,
        cancelButtonText: 'Cancel',
        allowOutsideClick: false,
        preConfirm: () => {
          const port = Number(document.getElementById('swalPortInput').value);
          if (!port || !Number.isInteger(port) || port < 1 || port > 65535) {
            Swal.showValidationMessage('Port must be a number between 1 and 65535');
            return false;
          }
          const ngrokTokenEl = document.getElementById('swalNgrokTokenInput');
          return { port, ngrokToken: ngrokTokenEl ? ngrokTokenEl.value.trim() : '' };
        }
      });
      if (dismiss || !value) return;

      const addPortButton = $('addPortBtn');
      setBusy(addPortButton, true, 'Creating link...');
      Swal.fire({
        title: 'Creating link…',
        html: `<div class="port-progress" role="progressbar" aria-busy="true" aria-label="Creating link"><div class="port-progress-track"><div class="port-progress-fill"></div></div><div class="port-progress-label">Menyiapkan tunnel…</div></div>`,
        showConfirmButton: false,
        showCancelButton: false,
        allowOutsideClick: false,
        allowEscapeKey: false,
        background: '#19191e',
        color: '#f4f4f6',
        didOpen: () => { try { Swal.showLoading(); } catch (_) {} }
      });

      try {
        const data = await requestJson('/api/ports/expose', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ port: value.port, via: 'ngrok', ngrokToken: value.ngrokToken || '' })
        });
        if (!data.ok) throw new Error(data.message || 'Failed to add port');
        const viaName = data.via === 'direct' ? 'Public IP' : 'Ngrok Tunnel';
        try { Swal.close(); } catch (_) {}
        await notify({
          icon: 'success',
          title: 'Port added',
          html: `<div class="swal2-detail">
            <div class="swal2-detail-row"><span>Port</span><b>${esc(String(data.port))}</b></div>
            <div class="swal2-detail-row"><span>Via</span><b>${esc(viaName)}</b></div>
            <div class="swal2-detail-row"><span>Link</span><b><a href="${esc(data.url)}" target="_blank" rel="noopener noreferrer">${esc(data.url)}</a></b></div>
          </div>`
        });
        await loadPorts();
      } catch (e) {
        try { Swal.close(); } catch (_) {}
        const message = /invalid public link method/i.test(e.message)
          ? 'The server is still running an old provider version. Restart npm run dev / vyssh, then reload the dashboard.'
          : e.message;
        await notifyError('Failed to add port', message);
      } finally {
        setBusy(addPortButton, false);
      }
    };

    $('portsBody').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-remove-port]');
      if (!btn) return;
      const port = Number(btn.dataset.removePort);
      const confirm = await notify({
        icon: 'warning',
        title: 'Remove port from the public list?',
        text: `The link for port ${port} will be removed and its tunnel stopped. The process on the server keeps running.`,
        showCancelButton: true,
        confirmButtonText: 'Remove port',
        cancelButtonText: 'Cancel',
        confirmButtonColor: '#e11d48'
      });
      if (!confirm.isConfirmed) return;

      try {
        const data = await requestJson('/api/ports/remove', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ port })
        });
        if (!data.ok) throw new Error(data.message || 'Failed to remove port');
        await notify({ icon: 'success', title: 'Port removed', text: data.message, timer: 1500, showConfirmButton: false });
        await loadPorts();
      } catch (err) {
        notifyError('Failed to remove port', err.message);
      }
    });

    $('portsBody').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-stop-tunnel]');
      if (!btn) return;
      const port = Number(btn.dataset.stopTunnel);
      const confirm = await notify({
        icon: 'warning',
        title: 'Stop tunnel?',
        text: `The public link for port ${port} will stop.`,
        showCancelButton: true,
        confirmButtonText: 'Stop',
        confirmButtonColor: '#e11d48',
        cancelButtonText: 'Cancel'
      });
      if (!confirm.isConfirmed) return;
      try {
        const data = await requestJson('/api/ports/tunnel/stop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ port })
        });
        if (!data.ok) throw new Error(data.message || 'Failed to stop tunnel');
        notify({ icon: 'success', title: 'Tunnel stopped', text: data.message, timer: 1500, showConfirmButton: false });
        await loadPorts();
      } catch (err) {
        notifyError('Failed', err.message);
      }
    });

    $('portsBody').addEventListener('click', async (e) => {
      const button = e.target.closest('[data-copy]');
      if (!button) return;
      const icon = button.querySelector('i');
      try {
        await navigator.clipboard.writeText(button.dataset.copy);
        icon.className = 'fa-solid fa-check';
        setTimeout(() => { icon.className = 'fa-regular fa-copy'; }, 1200);
      } catch (_) {
        notifyError('Failed to copy', 'Copy the link manually.');
      }
    });

    let logsLastData = null;
    let logsFilter = 'all';

    function drawLogChart(buckets) {
      const canvas = $('logsChart');
      if (!canvas) return;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width < 10 || height < 10) return;
      const dpr = window.devicePixelRatio || 1;
      const pixelWidth = Math.round(width * dpr);
      const pixelHeight = Math.round(height * dpr);
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      ctx.strokeStyle = 'rgba(255,255,255,.05)';
      ctx.lineWidth = 1;
      for (let i = 1; i < 4; i++) {
        const y = (height / 4) * i;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }

      const list = Array.isArray(buckets) && buckets.length ? buckets : [];
      if (!list.length) return;
      const padX = 12;
      const padY = 16;
      const baseline = height - padY;
      const max = Math.max(1, ...list.map((b) => Number(b.total) || 0));

      const toPoints = (pick) => list.map((bucket, i) => {
        const value = Math.max(0, Number(pick(bucket)) || 0) / max;
        return {
          x: padX + (i / Math.max(1, list.length - 1)) * (width - padX * 2),
          y: padY + (1 - Math.min(1, value)) * (height - padY * 2)
        };
      });

      function curveTo(points) {
        if (points.length < 2) {
          if (points.length) ctx.lineTo(points[0].x, points[0].y);
          return;
        }
        for (let i = 0; i < points.length - 1; i++) {
          const p0 = points[i - 1] || points[i];
          const p1 = points[i];
          const p2 = points[i + 1];
          const p3 = points[i + 2] || p2;
          ctx.bezierCurveTo(
            p1.x + (p2.x - p0.x) / 6, p1.y + (p2.y - p0.y) / 6,
            p2.x - (p3.x - p1.x) / 6, p2.y - (p3.y - p1.y) / 6,
            p2.x, p2.y
          );
        }
      }

      function paintLine(points, stroke, fillTop) {
        const first = points[0];
        const last = points[points.length - 1];
        const gradient = ctx.createLinearGradient(0, 0, 0, height);
        gradient.addColorStop(0, fillTop);
        gradient.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.beginPath();
        ctx.moveTo(first.x, baseline);
        ctx.lineTo(first.x, first.y);
        curveTo(points);
        ctx.lineTo(last.x, baseline);
        ctx.closePath();
        ctx.fillStyle = gradient;
        ctx.fill();

        ctx.beginPath();
        ctx.moveTo(first.x, first.y);
        curveTo(points);
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 2.2;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(last.x, last.y, 3.5, 0, Math.PI * 2);
        ctx.fillStyle = stroke;
        ctx.fill();
      }

      paintLine(toPoints((b) => b.total), '#e5e5e5', 'rgba(255,255,255,.32)');
      if (list.some((b) => (Number(b.error) || 0) > 0)) {
        paintLine(toPoints((b) => b.error), '#f87171', 'rgba(248,113,113,.28)');
      }

      ctx.strokeStyle = 'rgba(255,255,255,.12)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, baseline + 0.5);
      ctx.lineTo(width, baseline + 0.5);
      ctx.stroke();
    }

    function renderLogs(data) {
      const lines = Array.isArray(data?.lines) ? data.lines : [];
      const counts = { info: 0, ok: 0, warn: 0, error: 0 };
      lines.forEach((line) => { if (counts[line.level] !== undefined) counts[line.level] += 1; });
      const visible = lines.filter((line) => logsFilter === 'all' || line.level === logsFilter);

      $('logsMeta').textContent = `${data?.file || 'app.log'} · ${lines.length} lines loaded`;
      $('logsCount').textContent = `${visible.length} lines`;
      $('logsStats').innerHTML = [
        { label: 'Total', value: lines.length, cls: '' },
        { label: 'Info', value: counts.info + counts.ok, cls: '' },
        { label: 'Warn', value: counts.warn, cls: 'is-warn' },
        { label: 'Error', value: counts.error, cls: 'is-error' }
      ].map((s) => `<div class="log-stat ${s.cls}"><span>${esc(s.label)}</span><b>${Number(s.value) || 0}</b></div>`).join('');

      $('logsBody').innerHTML = visible.length
        ? visible.map((line) => {
            const tag = line.tag || String(line.level || '').toUpperCase();
            return `<div class="log-line ${line.level === 'error' ? 'is-error' : ''}">
              <span class="log-n">${esc(line.n)}</span>
              <span class="log-tag ${esc(line.level)}">${esc(tag)}</span>
              <span class="log-msg">${esc(line.raw)}</span>
            </div>`;
          }).join('')
        : `<div class="logs-empty"><i class="fa-solid fa-${data?.message ? 'triangle-exclamation' : 'scroll'}"></i><span>${esc(data?.message || (logsFilter === 'all' ? 'No logs yet.' : `No ${logsFilter} log entries.`))}</span></div>`;

      drawLogChart(data?.buckets);
    }

    async function loadLogs() {
      $('logsMeta').textContent = 'Loading...';
      try {
        const limit = Number($('logsLimit')?.value || 200);
        const data = await requestJson(`/api/logs?lines=${limit}`);
        if (!data.ok) throw new Error(data.message || 'Failed to load logs');
        logsLastData = data;
        renderLogs(data);
      } catch (e) {
        logsLastData = null;
        $('logsMeta').textContent = 'Error: ' + e.message;
        $('logsBody').innerHTML = `<div class="logs-empty"><i class="fa-solid fa-triangle-exclamation"></i><span>${esc(e.message)}</span></div>`;
      }
    }

    $('refreshLogsBtn').onclick = loadLogs;
    $('clearLogsBtn').onclick = async () => {
      const confirm = await notify({
        icon: 'warning',
        title: 'Clear logs?',
        text: 'app.log will be cleared. The CLI (vyssh logs) is cleared too because it reads the same file.',
        showCancelButton: true,
        confirmButtonText: 'Clear logs',
        confirmButtonColor: '#e11d48',
        cancelButtonText: 'Cancel'
      });
      if (!confirm.isConfirmed) return;
      try {
        const data = await requestJson('/api/logs/clear', jsonPost({}));
        if (!data.ok) throw new Error(data.message || 'Failed to clear logs');
        notify({ icon: 'success', title: 'Logs cleared', text: data.message, timer: 1500, showConfirmButton: false });
        await loadLogs();
      } catch (err) {
        notifyError('Failed to clear log', err.message);
      }
    };
    if ($('logsLimit')) $('logsLimit').onchange = loadLogs;
    document.querySelectorAll('[data-log-filter]').forEach((button) => {
      button.onclick = () => {
        logsFilter = button.dataset.logFilter;
        document.querySelectorAll('[data-log-filter]').forEach((item) => {
          const active = item === button;
          item.classList.toggle('active', active);
          item.setAttribute('aria-pressed', String(active));
        });
        renderLogs(logsLastData || {});
      };
    });

    const logChartObserver = new ResizeObserver(() => drawLogChart(logsLastData?.buckets));
    if ($('logsChart')) logChartObserver.observe($('logsChart'));

    setInterval(() => {
      if ($('panel-logs')?.classList.contains('active')) loadLogs();
    }, 10000);

    let ngrokTokenSaved = false;

    function setSettingsMsg(text, type) {
      const el = $('settingsMsg');
      if (!el) return;
      if (isSshNotConnected(text)) {
        text = 'SSH not connected';
        type = 'warning';
      }
      const colors = { error: '#fda4c4', success: '#f5f5f5', warning: '#f59e0b' };
      el.textContent = text || '';
      el.style.color = colors[type] || '';
    }

    function syncNoAuthUi() {
      const noAuth = $('setNoAuth').checked;
      $('setPass').disabled = noAuth;
      $('setKeyPath').disabled = noAuth;
    }

    async function loadSettings() {
      setSettingsMsg('Loading settings...');
      try {
        const [data, statusData] = await Promise.all([
          requestJson('/api/settings'),
          requestJson('/ssh/status').catch(() => null)
        ]);
        if (!data.ok) throw new Error(data.message || 'Failed to load settings');
        const settings = data.settings || {};
        if (statusData) refreshHostUi(statusData);
        renderHostProfileSelect();

        const editing = currentEditingHostId();
        fillHostForm(editing === NEW_HOST ? null : hostById(editing));
        $('setAppPort').value = settings.PORT || '3000';
        ngrokTokenSaved = settings.NGROK_AUTHTOKEN === '***';
        $('setNgrokToken').value = '';
        $('setNgrokToken').placeholder = ngrokTokenSaved
          ? 'Token stored · type to replace'
          : 'Enter Ngrok authtoken';
        syncNoAuthUi();
        renderHostHint();
        setSettingsMsg('');
        loadStatus();
        await loadSecurity();
        await loadProjectNgrokStatus();
      } catch (e) {
        setSettingsMsg('Error: ' + e.message, 'error');
      }
    }

    async function loadSecurity() {
      const data = await requestJson('/api/security');
      if (!data.ok) throw new Error(data.message || 'Failed to load security settings');
      if ($('appPasswordGate')) $('appPasswordGate').checked = !!data.requireLogin;
      if ($('appPasswordInput')) $('appPasswordInput').value = data.password || '';
    }

    async function loadProjectNgrokStatus() {
      const data = await requestJson('/api/ngrok/project');
      if (!data.ok) throw new Error(data.message || 'Failed to load Ngrok status');
      const button = $('projectNgrokBtn');
      const link = $('projectNgrokUrl');
      if (data.connected) {
        $('projectNgrokStatus').textContent = `Dashboard connected · port ${data.port} · Basic Auth on`;
        link.href = data.url;
        link.textContent = data.url;
        link.classList.remove('hidden');
        button.classList.remove('btn-primary');
        button.classList.add('btn-danger');
        button.innerHTML = '<i class="fa-solid fa-link-slash"></i> <span>Disconnect</span>';
        button.dataset.connected = 'true';
        button.title = 'Disconnect project Ngrok';
      } else {
        $('projectNgrokStatus').textContent = 'Dashboard not connected';
        link.removeAttribute('href');
        link.textContent = '';
        link.classList.add('hidden');
        button.classList.remove('btn-danger');
        button.classList.add('btn-primary');
        button.innerHTML = '<i class="fa-solid fa-link"></i> <span>Connect Project</span>';
        button.dataset.connected = 'false';
        button.title = 'Hubungkan dashboard ke Ngrok';
      }
    }

    async function toggleProjectNgrok() {
      const button = $('projectNgrokBtn');
      const disconnect = button.dataset.connected === 'true';
      button.disabled = true;
      button.innerHTML = disconnect
        ? '<i class="fa-solid fa-link-slash"></i> <span>Disconnecting...</span>'
        : '<i class="fa-solid fa-link"></i> <span>Connecting...</span>';
      try {
        if (disconnect) {
          const data = await requestJson('/api/ngrok/project/disconnect', { method: 'POST' });
          if (!data.ok) throw new Error(data.message || 'Failed to disconnect Ngrok');
          await loadProjectNgrokStatus();
          await loadPorts();
          await notify({ icon: 'success', title: 'Tunnel disconnected', text: data.message, timer: 1600, showConfirmButton: false });
          return;
        }

        const data = await requestJson('/api/ngrok/project/connect', { method: 'POST' });
        if (!data.ok) throw new Error(data.message || 'Failed to connect Ngrok');
        await loadProjectNgrokStatus();
        await loadPorts();
        await notify({
          icon: 'success',
          title: 'Project connected to Ngrok',
          html: `<div class="swal2-detail">
            <div class="swal2-detail-row"><span>Public URL</span><b><a href="${esc(data.url)}" rel="noopener noreferrer" target="_blank">${esc(data.url)}</a></b></div>
            <div class="swal2-detail-row"><span>Project port</span><b>${esc(String(data.port))}</b></div>
            <div class="swal2-detail-row"><span>Username</span><b>${esc(data.username)}</b></div>
            <div class="swal2-detail-row"><span>Basic Auth password</span><b>${esc(data.password)}</b></div>
          </div>`
        });
      } catch (e) {
        await notifyError('Ngrok project failed', e.message);
      } finally {
        button.disabled = false;
        await loadProjectNgrokStatus().catch(() => {});
      }
    }

    async function saveSettings() {
      const button = $('saveSettingsBtn');
      const ngrokToken = $('setNgrokToken').value.trim();
      setBusy(button, true, 'Saving...');
      setSettingsMsg('Saving and connecting SSH...');
      try {
        const payload = {
          label: $('setHostLabel').value.trim(),
          SSH_HOST: $('setHost').value.trim(),
          SSH_PORT: $('setPort').value.trim(),
          SSH_USERNAME: $('setUser').value.trim(),
          SSH_PASSWORD: $('setPass').value,
          SSH_PRIVATE_KEY_PATH: $('setKeyPath').value.trim(),
          SSH_NO_AUTH: $('setNoAuth').checked ? 'true' : 'false',
          PORT: $('setAppPort').value.trim(),
          NGROK_AUTHTOKEN: ngrokToken || (ngrokTokenSaved ? '***' : '')
        };

        const editing = currentEditingHostId();
        let data;
        if (editing === NEW_HOST) {
          data = await requestJson('/api/hosts', jsonPost({ ...payload, connect: true }));
          if (!data.ok) throw new Error(data.message || 'Failed to add host');
          if (data.host && data.host.id) editingHostId = data.host.id;
          if (!activeHostId && data.activeHostId) {
            activeHostId = data.activeHostId;
            localStorage.setItem('vyssh_active_host', activeHostId);
          }
        } else {
          payload.hostId = editing;
          data = await requestJson('/api/settings', jsonPost(payload));
          if (!data.ok) throw new Error(data.message || 'Failed to save');
        }
        refreshHostUi(data);
        renderHostProfileSelect();
        renderHostHint();

        if (ngrokToken) {
          ngrokTokenSaved = true;
          $('setNgrokToken').value = '';
        }
        $('setNgrokToken').placeholder = ngrokTokenSaved
          ? 'Token stored · type to replace'
          : 'Enter Ngrok authtoken';
        if (data.status) setStatusUi({ ...data.status, hosts: data.hosts, hostId: data.hostId || activeHostId });
        if (data.sshOk) {

          setSettingsMsg('');
          await notify({
            icon: 'success',
            title: '',
            text: data.message || 'Settings saved and SSH connected.',
            timer: 1500,
            showConfirmButton: false
          });
        } else if (/connecting/i.test(data.message || '')) {
          setSettingsMsg('Connecting SSH...', 'warning');
          await notify({
            icon: 'info',
            title: 'Connecting SSH',
            text: 'Host saved. The connection is being established — watch the status in the header.',
            timer: 2500,
            showConfirmButton: false
          });
          loadStatus();
        } else {
          setSettingsMsg('SSH not connected', 'warning');
          await notify({
            icon: 'info',
            title: 'SSH not connected',
            text: 'Settings saved. Connect SSH in Settings first.',
            timer: 3000,
            showConfirmButton: true
          });
        }
      } catch (e) {
        setSettingsMsg('Error: ' + e.message, 'error');
        await notifyError('Failed', e.message);
      } finally {
        setBusy(button, false);
      }
    }

    const SSH_PLACEHOLDER_USERS = ['your_token', 'token_anda', 'your_username', 'username'];

    function isSshPlaceholderUser(value) {
      return SSH_PLACEHOLDER_USERS.includes(String(value || '').trim().toLowerCase());
    }

    function isSshConfigured(status) {
      const host = String((status && status.sshHost) || '').trim();
      const username = String((status && status.sshUsername) || '').trim();
      return Boolean(host && username && !isSshPlaceholderUser(username));
    }

    function sshSetupFields(status) {
      const host = esc(status && status.sshHost && status.sshHost !== '127.0.0.1' ? status.sshHost : '');
      const port = esc(String(status && status.sshPort ? status.sshPort : 22));
      const rawUser = status && status.sshUsername ? String(status.sshUsername) : '';
      const user = esc(isSshPlaceholderUser(rawUser) ? '' : rawUser);
      return `
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;text-align:left;">
          <div class="set-field set-full">
            <label for="setupSshHost">Host</label>
            <input class="input" id="setupSshHost" placeholder="hostname or IP" value="${host}" autocomplete="off" autocapitalize="off" spellcheck="false">
          </div>
          <div class="set-field">
            <label for="setupSshPort">Port</label>
            <input class="input" id="setupSshPort" type="number" min="1" max="65535" placeholder="22" value="${port}">
          </div>
          <div class="set-field">
            <label for="setupSshUser">Username / Token</label>
            <input class="input" id="setupSshUser" placeholder="username or token" value="${user}" autocomplete="off" autocapitalize="off" spellcheck="false">
          </div>
          <div class="set-field set-full">
            <label for="setupSshPass">Password <small>optional</small></label>
            <input class="input" id="setupSshPass" type="password" placeholder="Leave empty when using a key or token" autocomplete="new-password">
          </div>
          <div class="set-field set-full">
            <label for="setupSshKeyPath">Private Key Path <small>optional</small></label>
            <input class="input" id="setupSshKeyPath" placeholder="Private key file location" autocomplete="off" autocapitalize="off" spellcheck="false">
          </div>
          <label class="set-check set-full" for="setupSshNoAuth">
            <input id="setupSshNoAuth" type="checkbox">
            <span><strong>No Auth</strong><small>Use this when the service accepts a token as the username.</small></span>
          </label>
        </div>
      `;
    }

    async function promptSshSetup(status) {
      const result = await Swal.fire({
        title: 'Configuration SSH',
        html: sshSetupFields(status),
        width: 520,
        background: '#19191e',
        color: '#f4f4f6',
        focusConfirm: false,
        showCancelButton: false,
        showCloseButton: false,
        confirmButtonText: 'Save & Connect',
        confirmButtonColor: '#b8b8b8',
        allowOutsideClick: false,
        allowEscapeKey: false,
        didOpen: () => {
          const noAuth = $('setupSshNoAuth');
          const pass = $('setupSshPass');
          const keyPath = $('setupSshKeyPath');
          const sync = () => {
            pass.disabled = noAuth.checked;
            keyPath.disabled = noAuth.checked;
          };
          noAuth.onchange = sync;
          sync();
          $('setupSshHost').focus();
        },
        preConfirm: () => {
          const host = $('setupSshHost').value.trim();
          const username = $('setupSshUser').value.trim();
          const port = Number.parseInt($('setupSshPort').value, 10);
          if (!host) {
            Swal.showValidationMessage('SSH Host is required');
            return false;
          }
          if (!username) {
            Swal.showValidationMessage('SSH Username / Token is required');
            return false;
          }
          if (!Number.isFinite(port) || port < 1 || port > 65535) {
            Swal.showValidationMessage('SSH Port must be between 1 and 65535');
            return false;
          }
          return {
            host,
            username,
            port,
            password: $('setupSshPass').value,
            keyPath: $('setupSshKeyPath').value.trim(),
            noAuth: $('setupSshNoAuth').checked
          };
        }
      });

      if (!result.isConfirmed || !result.value) return;
      const values = result.value;

      Swal.fire({
        title: 'Connecting SSH…',
        html: `<div class="port-progress" role="progressbar" aria-busy="true" aria-label="Connecting SSH"><div class="port-progress-track"><div class="port-progress-fill"></div></div><div class="port-progress-label">Saving configuration &amp; connecting…</div></div>`,
        showConfirmButton: false,
        showCancelButton: false,
        allowOutsideClick: false,
        allowEscapeKey: false,
        background: '#19191e',
        color: '#f4f4f6',
        didOpen: () => { try { Swal.showLoading(); } catch (_) {} }
      });

      try {
        const data = await requestJson('/api/settings', jsonPost({
          SSH_HOST: values.host,
          SSH_PORT: values.port,
          SSH_USERNAME: values.username,
          SSH_PASSWORD: values.noAuth ? '' : values.password,
          SSH_PRIVATE_KEY_PATH: values.noAuth ? '' : values.keyPath,
          SSH_NO_AUTH: values.noAuth ? 'true' : 'false'
        }));
        if (!data.ok) throw new Error(data.message || 'Failed to save SSH configuration');
        try { Swal.close(); } catch (_) {}
        if (data.status) setStatusUi(data.status);
        await loadSettings().catch(() => {});
        if (data.sshOk) {
          notify({ icon: 'success', title: 'SSH connected', text: data.message || 'The SSH connection is ready.', timer: 1600, showConfirmButton: false });
          connectTerminal(false).catch(() => {});
        } else {
          await notify({
            icon: 'info',
            title: 'SSH not connected',
            text: 'Configuration saved. Check the host, port, and login details, then connect again.'
          });
        }
      } catch (e) {
        try { Swal.close(); } catch (_) {}
        await notifyError('SSH configuration failed', e.message);
      }
    }

    const UPDATE_NPM_PACKAGE = 'vyssh';
    const UPDATE_PACKAGE_URL = `https://registry.npmjs.org/${UPDATE_NPM_PACKAGE}`;
    const UPDATE_PACKAGE_FETCH_URL = `${UPDATE_PACKAGE_URL}/latest`;
    const NOTIF_MAX = 10;

    let notifications = [];

    function renderNotifBadge() {
      const btn = $('notifBtn');
      const countEl = $('notifCount');
      if (!btn) return;
      const count = notifications.length;
      btn.hidden = false;
      if (count <= 0) {
        if (countEl) countEl.textContent = '';
        btn.setAttribute('aria-label', 'Notifications');
        return;
      }
      if (countEl) countEl.textContent = count > NOTIF_MAX ? `${NOTIF_MAX}+` : String(count);
      btn.setAttribute('aria-label', `Notifications (${count > NOTIF_MAX ? NOTIF_MAX + '+' : count})`);
    }

    renderNotifBadge();

    async function fetchNpmLatestVersion(packageName) {
      const res = await fetch(`https://registry.npmjs.org/${encodeURIComponent(packageName)}/latest`, { cache: 'no-store', headers: { Accept: 'application/json' } });
      if (!res.ok) return null;
      const remote = await res.json();

      return remote && remote.version ? remote.version : (remote && remote['dist-tags'] && remote['dist-tags'].latest) || null;
    }

    async function fetchServerUpdateCheck() {
      try {
        const data = await requestJson('/api/update-check');
        if (data && data.ok && data.latest) {
          return { latest: data.latest, current: data.current || null, package: data.package || UPDATE_NPM_PACKAGE };
        }
      } catch (_) {}
      return null;
    }

    function parseSemver(value) {
      const parts = String(value || '').trim().replace(/^v/i, '').split(/[.\-+]/).map((p) => parseInt(p, 10));
      return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
    }

    function isVersionOlder(current, latest) {
      const a = parseSemver(current);
      const b = parseSemver(latest);
      for (let i = 0; i < 3; i++) {
        if (a[i] < b[i]) return true;
        if (a[i] > b[i]) return false;
      }
      return false;
    }

    async function currentVersion() {
      try {
        const data = await requestJson('/api/version');
        return data && data.version ? data.version : null;
      } catch (_) { return null; }
    }

    async function checkForUpdate() {
      try {
        const fromServer = await fetchServerUpdateCheck();
        const current = fromServer ? fromServer.current : await currentVersion();
        const latest = fromServer
          ? fromServer.latest
          : (await fetchNpmLatestVersion(UPDATE_NPM_PACKAGE)) || (await fetchNpmLatestVersion('vyssh'));
        const updateAvailable = Boolean(current && latest && isVersionOlder(current, latest));
        notifications = updateAvailable ? [{ type: 'update', current, latest, package: fromServer ? fromServer.package : UPDATE_NPM_PACKAGE }] : [];

        try {
          localStorage.setItem('vyssh_update_latest', updateAvailable ? latest : '');
          localStorage.setItem('vyssh_update_current', current || '');
          localStorage.setItem('vyssh_update_package', fromServer ? fromServer.package : UPDATE_NPM_PACKAGE);
        } catch (_) {}
        renderNotifBadge();
        if (updateAvailable) showUpdateAlertOnce(current, latest, fromServer ? fromServer.package : UPDATE_NPM_PACKAGE);
      } catch (_) { notifications = []; renderNotifBadge(); }
    }

    function showUpdateAlertOnce(current, latest, pkg) {
      if (typeof Swal === 'undefined' || !latest) return;
      try {
        if (localStorage.getItem('vyssh_update_alerted') === latest) return;
      } catch (_) {}
      const cmd = `npm update -g ${pkg}`;
      const copyCmd = () => {
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(cmd).catch(() => {});
      };
      setTimeout(() => {
        if (typeof Swal === 'undefined' || (Swal.isVisible && Swal.isVisible())) return;
        try { localStorage.setItem('vyssh_update_alerted', latest); } catch (_) {}
        notify({
          icon: 'info',
          title: 'Latest version released',
          html: `A new update is available (v${esc(current)} &rarr; v${esc(latest)}).` +
            `<div style="margin-top:14px;padding:12px 14px;background:#1a1a20;border:1px solid #2d2d36;border-radius:10px;font-family:var(--mono,monospace);font-size:13px;text-align:left;overflow-x:auto;white-space:nowrap">${esc(cmd)}</div>`,
          showCancelButton: true,
          confirmButtonText: 'Copy command',
          cancelButtonText: 'Close',
          iconColor: '#fde68a',
          preConfirm: () => {
            copyCmd();
            const btn = Swal.getConfirmButton();
            if (btn) {
              btn.textContent = 'Copied!';
              setTimeout(() => {
                try {
                  const popup = Swal.getPopup();
                  const open = popup ? popup.querySelector('.swal2-confirm') : null;
                  if (open) open.textContent = 'Copy command';
                } catch (_) {}
              }, 1500);
            }
            return false;
          }
        });
      }, 800);
    }

    async function bootstrapStatus() {
      try {

        const hostsData = await requestJson('/api/hosts').catch(() => null);
        if (hostsData && hostsData.ok) {
          const previousActiveHostId = activeHostId;
          activeHostId = hostsData.activeHostId || '';
          if (activeHostId) localStorage.setItem('vyssh_active_host', activeHostId);
          else localStorage.removeItem('vyssh_active_host');
          sshHosts = Array.isArray(hostsData.hosts) ? hostsData.hosts : [];
          if (previousActiveHostId !== activeHostId) {
            syncFilesForActiveHost();
            if ($('panel-files').classList.contains('active')) loadFiles(currentPath);
          }
          renderHostMenu();
        }
        const status = await requestJson('/ssh/status');
        setStatusUi(status);
        if (!isSshConfigured(status)) await promptSshSetup(status);
      } catch (_) {}
    }

    function authLabel(mode) {
      return ({ 'private-key': 'Private Key', 'password': 'Password', 'no-auth': 'No Auth (token)', 'none': 'Not set' })[mode] || mode || '-';
    }

    async function testSshConnection() {
      const button = $('testConnBtn');
      setBusy(button, true, 'Testing...');
      setSettingsMsg('Testing SSH connection...');
      try {
        const data = await requestJson('/ssh/test', jsonPost({
          SSH_HOST: $('setHost').value.trim(),
          SSH_PORT: $('setPort').value.trim(),
          SSH_USERNAME: $('setUser').value.trim(),
          SSH_PASSWORD: $('setPass').value,
          SSH_PRIVATE_KEY_PATH: $('setKeyPath').value.trim(),
          SSH_NO_AUTH: $('setNoAuth').checked ? 'true' : 'false'
        }));

        const ok = !!data.ok;
        const rows = [
          { label: 'Status', value: ok ? 'Connected' : 'Failed', cls: ok ? 'is-ok' : 'is-error' },
          { label: 'Host', value: `${data.host || '-'}:${data.port || '-'}` },
          { label: 'User / Token', value: data.username || '-' },
          { label: 'Auth method', value: authLabel(data.authMode) },
          { label: 'Latency', value: data.latencyMs != null ? `${data.latencyMs} ms` : '-' },
          { label: 'Shell', value: ok ? (data.shellOk ? 'OK (exec)' : 'Connected') : '-' },
          { label: 'Time', value: new Date(data.timestamp || Date.now()).toLocaleString() }
        ];
        if (!ok && data.error) rows.push({ label: 'Error', value: data.error, cls: 'is-error' });

        setSettingsMsg(data.message || (ok ? 'Connection successful.' : 'Connection failed.'), ok ? 'success' : 'error');
        await notify({
          icon: ok ? 'success' : 'error',
          title: ok ? 'Connection Successful' : 'Connection Failed',
          html: `<div class="swal2-detail">${rows.map((r) => `<div class="swal2-detail-row ${r.cls || ''}"><span>${esc(r.label)}</span><b>${esc(r.value)}</b></div>`).join('')}</div>`,
          confirmButtonText: 'Close',
          confirmButtonColor: ok ? '#b8b8b8' : '#e11d48'
        });
      } catch (e) {
        setSettingsMsg('Error: ' + e.message, 'error');
        await notifyError('Connection Failed', e.message);
      } finally {
        setBusy(button, false);
      }
    }

    function setEnvMsg(text, type) {
      const el = $('envMsg');
      if (!el) return;
      el.textContent = text || '';
      el.style.color = type === 'error' ? '#fda4c4' : type === 'success' ? '#4ade80' : '';
    }

    function escEnv(v) { return esc(String(v == null ? '' : v)); }

    function renderEnvList(list) {
      const container = $('envList');
      if (!container) return;
      const items = Array.isArray(list) ? list : [];
      if (!items.length) { container.innerHTML = '<tr><td colspan="4"><div class="muted">No env yet.</div></td></tr>'; return; }
      container.innerHTML = items.map((item) => {
        const isSecret = item.type === 'secret';
        const masked = '•••';
        const valueCell = isSecret
          ? `<span class="env-masked">${masked}</span>`
          : `<span class="env-value-inner"><span class="env-value-text">${masked}</span><button class="btn btn-sm env-eye" type="button" data-env-eye="${escEnv(item.key)}" data-env-value="${escEnv(item.value)}" data-shown="false" aria-label="Show value"><i class="fa-solid fa-eye"></i></button></span>`;
        return `
        <tr class="env-row" data-env-key="${escEnv(item.key)}">
          <td class="env-key">${escEnv(item.key)}</td>
          <td class="env-value">${valueCell}</td>
          <td class="env-type"><span class="env-badge env-badge-${isSecret ? 'secret' : 'config'}">${isSecret ? 'secret' : 'config'}</span></td>
          <td class="env-actions"><div class="env-actions-inner">
            <button class="btn btn-sm" type="button" data-env-edit="${escEnv(item.key)}"><i class="fa-solid fa-pen"></i></button>
            <button class="btn btn-sm btn-danger" type="button" data-env-del="${escEnv(item.key)}"><i class="fa-solid fa-trash"></i></button>
          </div></td>
        </tr>`;
      }).join('');
      container.querySelectorAll('[data-env-eye]').forEach((btn) => {
        btn.onclick = () => {
          const shown = btn.dataset.shown === 'true';
          const val = shown ? '•••' : (btn.dataset.envValue || '');
          const text = btn.parentElement.querySelector('.env-value-text');
          if (text) text.textContent = val;
          btn.dataset.shown = shown ? 'false' : 'true';
          btn.setAttribute('aria-label', shown ? 'Show value' : 'Hide value');
          const icon = btn.querySelector('i');
          if (icon) icon.className = shown ? 'fa-solid fa-eye' : 'fa-solid fa-eye-slash';
        };
      });
      container.querySelectorAll('[data-env-edit]').forEach((btn) => { btn.onclick = () => editEnv(btn.getAttribute('data-env-edit')); });
      container.querySelectorAll('[data-env-del]').forEach((btn) => { btn.onclick = () => deleteEnv(btn.getAttribute('data-env-del')); });
    }

    async function loadEnv() {
      try {
        const data = await requestJson('/api/env');
        if (!data.ok) throw new Error(data.message || 'Failed to load env');
        renderEnvList(data.list || []);
      } catch (e) { setEnvMsg(e.message, 'error'); }
    }

    async function addEnv() {
      const result = await notify({
        icon: 'question',
        title: 'Add env',
        html: `<input id="swalEnvKey" class="swal2-input" placeholder="KEY" autocomplete="off" spellcheck="false">
               <input id="swalEnvValue" class="swal2-input" placeholder="value" autocomplete="off">
               <label class="set-check set-full env-type-toggle"><input id="swalEnvType" type="checkbox"><span><strong>Secret key</strong></span></label>`,
        showCancelButton: true,
        confirmButtonText: 'Add',
        cancelButtonText: 'Cancel',
        focusConfirm: false,
        preConfirm: () => {
          const key = (document.getElementById('swalEnvKey').value || '').trim();
          const value = document.getElementById('swalEnvValue').value || '';
          const type = document.getElementById('swalEnvType').checked ? 'secret' : 'config';
          if (!key) { Swal.showValidationMessage('Key wajib diisi.'); return false; }
          return { key, value, type };
        }
      });
      if (!result.isConfirmed || !result.value) return;
      try {
        const data = await requestJson('/api/env', jsonPost(result.value));
        if (!data.ok) throw new Error(data.message || 'Failed to save env');
        renderEnvList(data.list || []);
        await notify({ icon: 'success', title: 'Env added', timer: 1400, showConfirmButton: false });
        setEnvMsg('', 'success');
      } catch (e) { setEnvMsg(e.message, 'error'); await notifyError('Failed to add env', e.message); }
    }

    async function editEnv(key) {
      let current = '';
      let currentType = 'config';
      try { const d = await requestJson('/api/env'); const item = (d.list || []).find((e) => e.key === key); current = item ? item.value : ''; currentType = item && item.type === 'secret' ? 'secret' : 'config'; } catch (_) {}
      const result = await notify({
        icon: 'question',
        title: 'Edit env',
        html: `<input id="swalEnvKey" class="swal2-input" placeholder="KEY" autocomplete="off" spellcheck="false" value="${escEnv(key)}" readonly>
               <input id="swalEnvValue" class="swal2-input" placeholder="value" autocomplete="off" value="${escEnv(current)}">
               <label class="set-check set-full env-type-toggle"><input id="swalEnvType" type="checkbox"${currentType === 'secret' ? ' checked' : ''}><span><strong>Secret key</strong></span></label>`,
        showCancelButton: true,
        confirmButtonText: 'Save',
        cancelButtonText: 'Cancel',
        focusConfirm: false,
        preConfirm: () => ({ key, value: document.getElementById('swalEnvValue').value || '', type: document.getElementById('swalEnvType').checked ? 'secret' : 'config' })
      });
      if (!result.isConfirmed || !result.value) return;
      try {
        const data = await requestJson('/api/env', jsonPost(result.value));
        if (!data.ok) throw new Error(data.message || 'Failed to save env');
        renderEnvList(data.list || []);
        await notify({ icon: 'success', title: 'Env updated', timer: 1400, showConfirmButton: false });
      } catch (e) { setEnvMsg(e.message, 'error'); await notifyError('Failed to update env', e.message); }
    }

    async function deleteEnv(key) {
      const result = await notify({ icon: 'warning', title: 'Delete env?', showCancelButton: true, confirmButtonText: 'Delete', confirmButtonColor: '#e11d48' });
      if (!result.isConfirmed) return;
      try {
        const data = await requestJson('/api/env', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) });
        if (!data.ok) throw new Error(data.message || 'Failed to delete env');
        renderEnvList(data.list || []);
        await notify({ icon: 'success', title: 'Env deleted', timer: 1200, showConfirmButton: false });
      } catch (e) { setEnvMsg(e.message, 'error'); await notifyError('Failed to delete env', e.message); }
    }

    async function importEnv() {
      const result = await notify({
        icon: 'question',
        title: 'Import env',
        html: `<textarea id="swalEnvPaste" class="swal2-textarea" placeholder="Paste .env content" spellcheck="false" style="min-height:120px"></textarea>
               <input id="swalEnvFile" type="file" accept=".env,.txt,.json,text/plain,application/json" class="swal2-file">`,
        showCancelButton: true,
        confirmButtonText: 'Import',
        cancelButtonText: 'Cancel',
        focusConfirm: false,
        preConfirm: async () => {
          let text = (document.getElementById('swalEnvPaste').value || '').trim();
          const file = document.getElementById('swalEnvFile').files && document.getElementById('swalEnvFile').files[0];
          if (file) { try { text = (await file.text()).trim(); } catch (_) {} }
          if (!text) { Swal.showValidationMessage('Paste .env content or choose a file.'); return false; }
          return { content: text };
        }
      });
      if (!result.isConfirmed || !result.value) return;
      try {
        const data = await requestJson('/api/env/import', jsonPost(result.value));
        if (!data.ok) throw new Error(data.message || 'Failed to import env');
        renderEnvList(data.list || []);
        await notify({ icon: 'success', title: 'Env imported', timer: 1400, showConfirmButton: false });
      } catch (e) { setEnvMsg(e.message, 'error'); await notifyError('Failed to import env', e.message); }
    }

    const TAB_ROUTES = {
      status: '/', geodash: '/geodash', desktop: '/desktop', files: '/files',
      logs: '/logs', settings: '/settings', env: '/env', ports: '/ports'
    };

    function switchTab(tab, options = {}) {
      document.querySelectorAll('.tab').forEach((item) => { item.classList.remove('active'); item.removeAttribute('aria-current'); });
      document.querySelectorAll('.panel').forEach((panel) => panel.classList.remove('active'));
      const btn = document.querySelector(`.tab[data-tab="${tab}"]`);
      if (btn) { btn.classList.add('active'); btn.setAttribute('aria-current', 'page'); }
      const panel = $('panel-' + tab);
      if (panel) panel.classList.add('active');
      window.scrollTo(0, 0);
      const route = TAB_ROUTES[tab];
      if (route && (options.replace ? location.pathname !== route : true)) {
        history[options.replace ? 'replaceState' : 'pushState']({ tab }, '', route);
      }
      if (tab === 'status') {
        drawChart('signalChart', signalHistory);
        drawChart('cpuChart', cpuHistory);
        drawUptimeChart('uptimeChart', uptimeHistory);
        fitTerminal();
        if (!ws || ws.readyState > 1) connectTerminal();
      }
      if (tab === 'geodash') loadGeoDash();
      if (tab === 'files') loadFiles(currentPath);
      if (tab === 'ports') loadPorts();
      if (tab === 'logs') loadLogs();
      if (tab === 'settings') loadSettings();
      if (tab === 'env') loadEnv();
    }

    function routeTab(pathname) {
      return Object.entries(TAB_ROUTES).find(([, route]) => route === pathname)?.[0] || 'status';
    }

    window.addEventListener('popstate', (event) => {
      const tab = event.state?.tab || routeTab(location.pathname);
      if (tab) switchTab(tab, { replace: true });
    });

    switchTab(routeTab(location.pathname), { replace: true });

    async function applyAppSecurity() {
      const button = $('applyAppSecurityBtn');
      setBusy(button, true, 'Saving...');
      try {
        const gate = $('appPasswordGate');
        const gateOn = gate ? gate.checked : false;
        const pwEl = $('appPasswordInput');
        const pwValue = pwEl ? pwEl.value.trim() : '';

        const data = await requestJson('/api/security', jsonPost({
          requireLogin: gateOn,
          password: pwValue
        }));
        if (!data.ok) throw new Error(data.message || 'Failed to save security settings');

        await notify({ icon: 'success', title: 'Applied', timer: 1400, showConfirmButton: false });
        location.reload();
      } catch (e) {
        await notifyError('Apply failed', e && e.message ? e.message : 'Failed to save');
      } finally {
        setBusy(button, false);
      }
    }

    async function isLoginRequired() {
      try {
        const data = await requestJson('/api/security/state');
        return !!(data.ok && data.requireLogin && !data.authenticated);
      } catch (_) {
        return false;
      }
    }

    async function resetSetup() {
      const result = await notify({ icon: 'warning', title: 'Reset setup?', text: 'All connection settings will be cleared.', showCancelButton: true, confirmButtonText: 'Reset', confirmButtonColor: '#e11d48' });
      if (!result.isConfirmed) return;
      const button = $('resetSettingsBtn');
      setBusy(button, true, 'Resetting...');
      setSettingsMsg('Resetting setup...');
      try {
        const data = await requestJson('/api/settings/reset', { method: 'POST' });
        if (!data.ok) throw new Error(data.message || 'Reset failed');
        ['setHostLabel', 'setHost', 'setPort', 'setUser', 'setPass', 'setKeyPath', 'setAppPort', 'setNgrokToken'].forEach((id) => { $(id).value = ''; });
        ngrokTokenSaved = false;
        $('setNgrokToken').placeholder = 'Enter Ngrok authtoken';
        $('setNoAuth').checked = false;
        syncNoAuthUi();
        editingHostId = '';
        refreshHostUi(data);
        renderHostProfileSelect();
        renderHostHint();
        if (data.status) setStatusUi({ ...data.status, hosts: data.hosts, hostId: '' });
        setSettingsMsg(data.message || 'Setup reset.', 'success');
        notify({ icon: 'success', title: 'Reset', text: data.message || 'All fields cleared', timer: 1500, showConfirmButton: false });
      } catch (e) {
        setSettingsMsg('Error: ' + e.message, 'error');
        notifyError('Reset failed', e.message);
      } finally {
        setBusy(button, false);
      }
    }

    $('saveSettingsBtn').onclick = saveSettings;

    $('testConnBtn').onclick = testSshConnection;
    $('resetSettingsBtn').onclick = resetSetup;
    $('projectNgrokBtn').onclick = toggleProjectNgrok;

    document.querySelectorAll('[data-toggle-secret]').forEach((button) => {
      button.onclick = () => {
        const input = $(button.dataset.toggleSecret);
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        button.querySelector('i').className = show ? 'fa-regular fa-eye-slash' : 'fa-regular fa-eye';
        button.setAttribute('aria-label', show ? 'Hide' : 'Show');
      };
    });
    $('setNoAuth').onchange = syncNoAuthUi;
    if ($('appPasswordGate')) $('appPasswordGate').onchange = () => {};
    if ($('applyAppSecurityBtn')) $('applyAppSecurityBtn').onclick = applyAppSecurity;
    if ($('addEnvBtn')) $('addEnvBtn').onclick = () => { switchTab('env'); };
    if ($('termPortsBtn')) $('termPortsBtn').onclick = () => { switchTab('ports'); };
    if ($('envAddBtn')) $('envAddBtn').onclick = addEnv;
    if ($('envImportBtn')) $('envImportBtn').onclick = importEnv;

    (async () => {
      if (await isLoginRequired()) {
        location.replace('/login');
        return;
      }
      bootstrapStatus().finally(() => {

        loadTerminalSessions()
          .then(() => connectTerminal(false))
          .catch((error) => setTermStatus(error.message || 'Failed to load terminal session', '#ef4444'));
      });
      checkForUpdate();
      loadSystem();
      setInterval(loadStatus, 5000);
      setInterval(loadSystem, 10000);
    })();
