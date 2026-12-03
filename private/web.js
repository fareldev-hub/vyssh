    const $ = (id) => document.getElementById(id);
    const touchQuery = window.matchMedia('(pointer: coarse)');
    const smallQuery = window.matchMedia('(max-width: 720px)');
    const STATUS_COLORS = { connected: '#e5e5e5', connecting: '#f5d943', reconnecting: '#f5d943' };
    const SIGNAL_MAX = 40;
    const CPU_MAX = 30;

    let currentPath = '.';
    let term, fitAddon, ws, termReconnectTimer, fitFrame;
    let lastTermError = '';
    let activeTerminalSessionId = localStorage.getItem('vyssh_terminal_session') || '';
    let terminalSessionChoices = [];
    let vncClient = null;
    let noVncModulePromise = null;

    function esc(value) {
      return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function notify(options) {
      return Swal.fire({ background: '#19191e', color: '#f4f4f6', confirmButtonColor: '#b8b8b8', ...options });
    }

    function notifyError(title, text) {
      return notify({ icon: 'error', title, text });
    }

    const API_KEY = localStorage.getItem('vyssh_api_key') || '';

    async function requestJson(url, options) {
      const opts = options || {};
      opts.headers = opts.headers || {};
      if (API_KEY) opts.headers['X-API-Key'] = API_KEY;
      const res = await fetch(url, opts);
      if (res.status === 401) {
        localStorage.removeItem('vyssh_api_key');
        location.reload();
        throw new Error('Authentication required');
      }
      const contentType = res.headers.get('content-type') || '';
      if (!/application\/(?:[a-z0-9.-]+\+)?json\b/i.test(contentType)) {
        if (res.status === 404) {
          throw new Error('Endpoint tidak ditemukan (404) · server masih memakai kode lama. Restart proses Node/server, lalu muat ulang halaman.');
        }
        const responseType = /text\/html/i.test(contentType) ? 'halaman HTML' : 'respons non-JSON';
        throw new Error(`Server mengembalikan ${responseType} untuk permintaan API (HTTP ${res.status}). Periksa URL server, lalu perbarui atau mulai ulang aplikasi.`);
      }
      return res.json();
    }

    function jsonPost(body) {
      return { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': API_KEY }, body: JSON.stringify(body) };
    }

    function setApiKey(key) {
      localStorage.setItem('vyssh_api_key', key);
      location.reload();
    }

    function clearApiKey() {
      localStorage.removeItem('vyssh_api_key');
      location.reload();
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
        document.querySelectorAll('.tab').forEach((item) => {
          item.classList.remove('active');
          item.removeAttribute('aria-current');
        });
        document.querySelectorAll('.panel').forEach((panel) => panel.classList.remove('active'));
        button.classList.add('active');
        button.setAttribute('aria-current', 'page');
        const tab = button.dataset.tab;
        $('panel-' + tab).classList.add('active');
        window.scrollTo(0, 0);
        if (tab === 'status') {
          drawChart('signalChart', signalHistory);
          drawChart('cpuChart', cpuHistory);
          fitTerminal();
          if (!ws || ws.readyState > 1) connectTerminal();
        }
        if (tab === 'files') loadFiles(currentPath);
        if (tab === 'ports') loadPorts();
        if (tab === 'logs') loadLogs();
        if (tab === 'settings') loadSettings();
      };
    });

    const signalHistory = Array.from({ length: SIGNAL_MAX }, () => 0.08);
    const cpuHistory = Array.from({ length: CPU_MAX }, () => 0);

    function drawChart(canvasId, values) {
      const canvas = $(canvasId);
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

      const padX = 12;
      const padY = 16;
      const points = values.map((value, i) => ({
        x: padX + (i / Math.max(1, values.length - 1)) * (width - padX * 2),
        y: padY + (1 - value) * (height - padY * 2)
      }));
      const first = points[0];
      const last = points[points.length - 1];

      const gradient = ctx.createLinearGradient(0, 0, 0, height);
      gradient.addColorStop(0, 'rgba(255,255,255,.32)');
      gradient.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.beginPath();
      ctx.moveTo(first.x, height - padY);
      points.forEach((p) => ctx.lineTo(p.x, p.y));
      ctx.lineTo(last.x, height - padY);
      ctx.closePath();
      ctx.fillStyle = gradient;
      ctx.fill();

      ctx.beginPath();
      points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.strokeStyle = '#e5e5e5';
      ctx.lineWidth = 2.2;
      ctx.lineJoin = 'round';
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(last.x, last.y, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = '#e5e5e5';
      ctx.fill();
    }

    const chartObserver = new ResizeObserver(() => {
      drawChart('signalChart', signalHistory);
      drawChart('cpuChart', cpuHistory);
    });
    chartObserver.observe($('signalChart'));
    chartObserver.observe($('cpuChart'));

    function pushValue(history, value, max) {
      history.push(value);
      if (history.length > max) history.shift();
    }

    function pushSignal(status) {
      const pending = status === 'connecting' || status === 'reconnecting';
      pushValue(signalHistory, status === 'connected' ? 1 : pending ? 0.5 : 0.08, SIGNAL_MAX);
      drawChart('signalChart', signalHistory);
      $('signalLabel').textContent = status === 'connected' ? 'Koneksi stabil' : pending ? 'Menghubungkan...' : 'Terputus';
      $('signalValue').textContent = status.toUpperCase();
      $('signalValue').style.color = STATUS_COLORS[status] || '#fa4384';
    }

    function setStatusUi(data) {
      const status = data.status || 'disconnected';
      const color = STATUS_COLORS[status] || '#fa4384';
      const hostText = `${data.sshUsername || '-'}@${data.sshHost || '-'}:${data.sshPort || '-'}`;
      pushSignal(status);

      $('heroStatus').textContent = status;
      $('heroDot').style.color = color;
      const sideDot = $('sideDot');
      sideDot.style.background = color;
      sideDot.style.boxShadow = `0 0 0 4px ${color}22`;
      sideDot.title = status;
      $('sysHost').textContent = hostText;

      const labels = { connected: 'Connected', connecting: 'Connecting...', reconnecting: 'Reconnecting...' };
      $('settingsDot').style.color = color;
      $('settingsConnText').textContent = labels[status] || 'Disconnected';
      const badge = $('settingsBadge');
      if (badge) badge.className = 'badge ' + status;
      const badgeText = $('settingsBadgeText');
      if (badgeText) badgeText.textContent = status;
    }

    async function loadStatus() {
      try {
        setStatusUi(await requestJson('/ssh/status'));
      } catch (_) {}
    }

    async function loadSystem() {
      try {
        const data = await requestJson('/api/system');
        if (!data.ok) throw new Error(data.message || 'Gagal');
        $('sysPlatform').textContent = data.platform?.pretty || '-';
        $('sysUptime').textContent = data.uptime?.text || (data.uptime?.seconds != null ? data.uptime.seconds + 's' : '-');

        const cpu = data.cpu || {};
        const gpu = (data.gpus || [])[0];
        const gpuName = gpu ? (typeof gpu === 'string' ? gpu : gpu.name) : '';
        const hasUsage = cpu.usagePercent != null;
        const usage = hasUsage ? Math.round(cpu.usagePercent) : 0;
        $('procTitle').textContent = !cpu.model && gpuName ? 'GPU' : 'CPU';
        pushValue(cpuHistory, Math.max(0, Math.min(100, Number(usage) || 0)) / 100, CPU_MAX);
        drawChart('cpuChart', cpuHistory);
        $('cpuUsageText').textContent = hasUsage ? usage + '%' : '-';
        $('cpuModel').textContent = [cpu.model || gpuName || 'Processor', cpu.cores ? cpu.cores + ' cores' : ''].filter(Boolean).join(' • ');
        $('cpuModel').title = $('cpuModel').textContent;

        const memory = data.memory;
        $('ramUsage').textContent = memory ? memory.usedPercent + '%' : '-';
        $('ramTotal').textContent = memory ? memory.totalMB + ' MB' : '';
        $('ramBar').style.width = memory ? Math.min(100, memory.usedPercent) + '%' : '0%';
        $('ramDetail').textContent = memory ? `${memory.usedMB} / ${memory.totalMB} MB` : 'RAM tidak terdeteksi';

        const disks = data.disks || [];
        const root = disks.find((disk) => disk.target === '/') || disks[0];
        $('diskUsage').textContent = root ? root.percent + '%' : '-';
        $('diskTotal').textContent = root ? root.size || '' : '';
        $('diskBar').style.width = root ? Math.min(100, root.percent) + '%' : '0%';
        $('diskDetail').innerHTML = root
          ? disks.map((disk) => `<div class="disk-row"><span>${esc(disk.target)}</span><span>${esc(disk.used)}/${esc(disk.size)} (${esc(disk.percent)}%)</span></div>`).join('')
          : 'Disk tidak terdeteksi';
      } catch (_) {}
    }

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
      if (!window.Terminal) throw new Error('xterm.js tidak ter-load');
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
      $('termStatus').textContent = text;
      $('termDot').style.color = color;
    }

    async function connectTerminal(autoRetry = true, options = {}) {
      if (!activeTerminalSessionId) {
        try {
          await loadTerminalSessions();
        } catch (e) {
          setTermStatus('Gagal memuat sesi terminal', '#ef4444');
          return;
        }
      }
      let status;
      try {
        const res = await fetch('/ssh/status');
        status = await res.json();
      } catch (_) {
        setTermStatus('Gagal cek status SSH', '#ef4444');
        return;
      }

      const isConfigured = Boolean(status.sshHost && status.sshUsername);
      const isConnected = status.status === 'connected';

      if (!isConfigured) {
        setTermStatus('SSH belum dikonfigurasi', '#f59e0b');
        term?.write('\r\n[SSH] Silakan konfigurasi SSH di Settings terlebih dahulu.\r\n');
        return;
      }
      if (!isConnected) {
        setTermStatus('Tidak terhubung', '#f59e0b');
        term?.write('\r\n[SSH] SSH belum terhubung. Konekkan SSH di Settings terlebih dahulu.\r\n');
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
      if (options.reset) query.set('reset', '1');
      const socket = new WebSocket(`${protocol}://${location.host}/ws/terminal?${query}`);
      ws = socket;
      lastTermError = '';
      setTermStatus('Menghubungkan...', '#f59e0b');
      socket.onopen = () => {
        if (ws !== socket) return;
        try { term.reset(); } catch (_) {}
        setTermStatus('Terhubung · sesi tersimpan', '#e5e5e5');
        fitTerminal();
        if ($('panel-status').classList.contains('active') && !touchQuery.matches) term.focus();
      };
      socket.onmessage = (e) => {
        if (ws !== socket) return;
        const message = typeof e.data === 'string' ? e.data : '';
        if (message.includes('[SSH ERROR]')) lastTermError = message.replace(/\r?\n/g, ' ').trim();
        term.write(message);
      };
      socket.onclose = () => {
        if (ws !== socket) return;
        const notConfigured = lastTermError && /belum (dikonfigurasi|terhubung)/i.test(lastTermError);
        setTermStatus(notConfigured ? 'SSH belum dikonfigurasi' : 'Terputus, tidak terhubung', '#f59e0b');
        clearTimeout(termReconnectTimer);

        if (notConfigured || !autoRetry) return;

        fetch('/ssh/status').then(async (r) => {
          try {
            const st = await r.json();
            if (st.status === 'connected') {
              setTermStatus('SSH telah terhubung, mencoba terminal...', '#e5e5e5');
              termReconnectTimer = setTimeout(() => connectTerminal(true), 3000);
            } else {
              setTermStatus('Menunggu SSH terhubung...', '#f59e0b');
              termReconnectTimer = setTimeout(() => connectTerminal(true), 5000);
            }
          } catch (_) {
            termReconnectTimer = setTimeout(() => connectTerminal(true), 5000);
          }
        });
      };
      socket.onerror = () => {
        if (ws !== socket) return;
        setTermStatus('Error', '#ef4444');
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
        throw new Error(data.message || 'Tidak ada sesi terminal');
      }
      terminalSessionChoices = data.sessions;
      if (!terminalSessionChoices.some((session) => session.id === activeTerminalSessionId)) {
        activeTerminalSessionId = data.defaultSessionId || terminalSessionChoices[0].id;
      }
      const activeSession = terminalSessionChoices.find((session) => session.id === activeTerminalSessionId);
      const sessionName = activeSession ? activeSession.name : 'Pilih sesi';
      $('termSessionsBtn').title = `Sesi aktif: ${sessionName} · Kelola sesi`;
      $('termSessionsBtn').setAttribute('aria-label', `Pilih sesi terminal, sesi aktif ${sessionName}`);
      localStorage.setItem('vyssh_terminal_session', activeTerminalSessionId);
    }

    async function switchTerminalSession(sessionId) {
      if (!sessionId || sessionId === activeTerminalSessionId) return;
      activeTerminalSessionId = sessionId;
      localStorage.setItem('vyssh_terminal_session', activeTerminalSessionId);
      await loadTerminalSessions();
      term?.reset();
      await connectTerminal(true);
      if ($('panel-ports').classList.contains('active')) loadPorts();
    }

    async function createTerminalSession() {
      $('termSessionsBtn').disabled = true;
      try {
        const data = await requestJson('/api/terminal/sessions', { method: 'POST' });
        if (!data.ok || !data.session?.id) throw new Error(data.message || 'Gagal membuat sesi');
        activeTerminalSessionId = data.session.id;
        localStorage.setItem('vyssh_terminal_session', activeTerminalSessionId);
        await loadTerminalSessions();
        term?.reset();
        await connectTerminal(true);
        if ($('panel-ports').classList.contains('active')) loadPorts();
      } catch (e) {
        await notifyError('Gagal membuat sesi', e.message);
      } finally {
        $('termSessionsBtn').disabled = false;
      }
    }

    async function closeTerminalSession() {
      if (terminalSessionChoices.length <= 1) return;
      const result = await notify({
        icon: 'warning',
        title: 'Tutup sesi terminal?',
        text: 'Shell pada sesi ini akan dihentikan. Sesi lain tetap berjalan.',
        showCancelButton: true,
        confirmButtonText: 'Tutup sesi',
        cancelButtonText: 'Batal',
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
        if (!data.ok) throw new Error(data.message || 'Gagal menutup sesi');
        activeTerminalSessionId = data.defaultSessionId;
        localStorage.setItem('vyssh_terminal_session', activeTerminalSessionId);
        await loadTerminalSessions();
        term?.reset();
        await connectTerminal(true);
        if ($('panel-ports').classList.contains('active')) loadPorts();
      } catch (e) {
        activeTerminalSessionId = previousSessionId;
        localStorage.setItem('vyssh_terminal_session', activeTerminalSessionId);
        await loadTerminalSessions().catch(() => {});
        await notifyError('Gagal menutup sesi', e.message);
        await connectTerminal(true);
      } finally {
        $('termSessionsBtn').disabled = false;
      }
    }

    async function showTerminalSessions() {
      try {
        await loadTerminalSessions();
      } catch (e) {
        await notifyError('Gagal memuat sesi', e.message);
        return;
      }
      const sessions = terminalSessionChoices.map((session) => {
        const selected = session.id === activeTerminalSessionId;
        const activity = session.active ? 'Shell aktif' : 'Belum terhubung';
        return `<button aria-pressed="${selected}" class="term-session-option${selected ? ' active' : ''}" data-terminal-session="${esc(session.id)}" type="button">
          <span class="term-session-option-icon"><i class="fa-solid fa-terminal"></i></span>
          <span class="term-session-option-copy"><strong>${esc(session.name)}</strong><small>${activity} · ${session.clients} klien</small></span>
          <span class="term-session-option-check"><i class="fa-solid fa-check"></i></span>
        </button>`;
      }).join('');

      await Swal.fire({
        title: 'Sesi Terminal',
        html: `<div class="term-session-manager">
          <p class="term-session-hint">Pilih sesi untuk menyambung kembali ke shell dan riwayatnya.</p>
          <div class="term-session-list">${sessions}</div>
          <div class="term-session-actions">
            <button class="btn btn-sm btn-primary" data-new-terminal-session type="button"><i class="fa-solid fa-plus"></i> Sesi baru</button>
            <button class="btn btn-sm btn-danger" data-close-terminal-session type="button" ${terminalSessionChoices.length <= 1 ? 'disabled' : ''}><i class="fa-solid fa-xmark"></i> Tutup sesi</button>
          </div>
        </div>`,
        showConfirmButton: false,
        showCancelButton: true,
        cancelButtonText: 'Selesai',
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
      $('vncDesktopName').textContent = 'VNC diteruskan melalui SSH ke 127.0.0.1:' + $('vncPort').value + '.';
      setVncStatus('Belum terhubung');
    }

    async function connectVnc() {
      if (vncClient) return;
      const port = Number($('vncPort').value);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        setVncStatus('Port VNC tidak valid', 'error');
        $('vncPort').focus();
        return;
      }

      const button = $('vncConnectBtn');
      setBusy(button, true, 'Menyambungkan...');
      setVncStatus('Memuat klien VNC...', 'connecting');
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
        setVncStatus('Membuka tunnel SSH...', 'connecting');
        const ticketData = await requestJson('/api/vnc/ticket', jsonPost({ port }));
        if (!ticketData.ok) throw new Error(ticketData.message || 'Gagal membuat tunnel VNC');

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
          $('vncDesktopName').textContent = 'VNC diteruskan melalui SSH ke 127.0.0.1:' + port + '.';
          setVncStatus('Desktop terhubung', 'connected');
        });
        client.addEventListener('credentialsrequired', async () => {
          let password = $('vncPassword').value;
          if (!password) {
            const result = await Swal.fire({
              title: 'Password VNC',
              input: 'password',
              inputPlaceholder: 'Masukkan password VNC',
              showCancelButton: true,
              confirmButtonText: 'Lanjutkan',
              cancelButtonText: 'Putuskan',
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
          setVncStatus(event.detail?.clean ? 'Sesi berakhir' : 'Koneksi terputus', event.detail?.clean ? 'idle' : 'error');
        });
        client.addEventListener('securityfailure', (event) => {
          if (vncClient === client) setVncStatus(event.detail?.reason || 'Autentikasi VNC gagal', 'error');
        });
      } catch (error) {
        const message = error.message && /dynamically imported module/i.test(error.message)
          ? 'Library VNC gagal dimuat dari CDN. Periksa koneksi internet lalu coba lagi.'
          : error.message || 'Gagal menyambungkan VNC';
        setVncStatus(message, 'error');
        $('vncDisconnectBtn').disabled = true;
        $('vncFullscreenBtn').disabled = true;
        notifyError('Gagal menyambungkan desktop', message);
      } finally {
        setBusy(button, false);
        button.disabled = Boolean(vncClient);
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
    const downloadUrl = (path) => '/api/files/download?path=' + encodeURIComponent(path);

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

    function clearSelection() {
      selected = null;
      document.querySelectorAll('.fm-item.selected').forEach((item) => item.classList.remove('selected'));
      $('fmActionBar').classList.add('hidden');
    }

    function fileItem({ path, name, isDir, isUp, meta, icon }) {
      return `<div class="fm-item ${isDir ? 'is-dir' : 'is-file'}" role="button" tabindex="0" data-path="${esc(path)}" data-name="${esc(name)}" data-dir="${isDir}" ${isUp ? 'data-up="true"' : 'draggable="true"'}>
        <div class="fm-icon"><i class="fa-solid ${icon}"></i></div>
        <div class="fm-name" title="${esc(name)}">${esc(name)}</div>
        <div class="fm-meta">${esc(meta)}</div>
      </div>`;
    }

    async function loadFiles(path) {
      currentPath = path || currentPath || '.';
      $('pathInput').value = currentPath;
      clearSelection();
      try {
        const data = await requestJson('/api/files?path=' + encodeURIComponent(currentPath));
        if (!data.ok) throw new Error(data.message || 'Gagal');
        currentPath = data.path;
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
        $('filesBody').innerHTML = items.join('') || '<div class="fm-empty">Folder kosong</div>';
      } catch (e) {
        $('filesBody').innerHTML = `<div class="fm-empty">Error: ${esc(e.message)}</div>`;
      }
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

    async function fileAction(url, body, errorTitle = 'Gagal') {
      try {
        const data = await requestJson(url, jsonPost(body));
        if (!data.ok) throw new Error(data.message || errorTitle);
        await loadFiles(currentPath);
        return true;
      } catch (e) {
        notifyError(errorTitle, e.message);
        return false;
      }
    }

    async function mkdir() {
      const result = await notify({ title: 'Folder baru', input: 'text', inputPlaceholder: 'Nama folder', showCancelButton: true });
      if (!result.isConfirmed || !result.value) return;
      await fileAction('/api/files/mkdir', { path: joinPath(currentPath, result.value) });
    }

    async function deleteItem({ path, isDir }) {
      const result = await notify({ icon: 'warning', title: 'Hapus item?', text: path, showCancelButton: true, confirmButtonText: 'Hapus', confirmButtonColor: '#e11d48' });
      if (result.isConfirmed) await fileAction('/api/files/delete', { path, recursive: isDir });
    }

    async function renameItem({ path }) {
      const result = await notify({ title: 'Rename', input: 'text', inputValue: path, showCancelButton: true });
      if (!result.isConfirmed || !result.value || result.value === path) return;
      await fileAction('/api/files/rename', { from: path, to: result.value });
    }

    async function uploadFile(file) {
      if (!file) return;
      const form = new FormData();
      form.append('file', file);
      $('uploadLabel').textContent = 'Uploading...';
      $('uploadInput').disabled = true;
      try {
        const data = await requestJson('/api/files/upload?path=' + encodeURIComponent(currentPath), { method: 'POST', body: form });
        if (!data.ok) throw new Error(data.message || 'Upload gagal');
        await loadFiles(currentPath);
      } catch (e) {
        notifyError('Upload gagal', e.message);
      } finally {
        $('uploadLabel').textContent = 'Upload';
        $('uploadInput').disabled = false;
      }
    }

    $('fmOpenBtn').onclick = () => {
      if (!selected) return;
      if (selected.isDir) loadFiles(selected.path);
      else openFile(selected.path, selected.name);
    };
    $('fmMoveBtn').onclick = () => selected && openMoveModal(selected.path);
    $('fmRenameBtn').onclick = () => selected && renameItem(selected);
    $('fmDeleteBtn').onclick = () => selected && deleteItem(selected);
    $('goBtn').onclick = () => loadFiles($('pathInput').value || '.');
    $('upBtn').onclick = () => loadFiles(parentPath(currentPath));
    $('refreshFilesBtn').onclick = () => loadFiles(currentPath);
    $('mkdirBtn').onclick = mkdir;
    $('uploadInput').onchange = (e) => {
      uploadFile(e.target.files[0]);
      e.target.value = '';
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
      currentFilePath = path;
      $('modalFileName').textContent = name;
      $('fileModal').classList.remove('hidden');
      setModalButtons();
      const source = esc(downloadUrl(path));
      const media = isImage(name) ? `<img src="${source}" alt="${esc(name)}">`
        : isVideo(name) ? `<video src="${source}" controls autoplay playsinline></video>`
        : isAudio(name) ? `<audio src="${source}" controls autoplay></audio>`
        : '';
      if (media) {
        $('modalBody').innerHTML = `<div class="modal-media">${media}</div>`;
        return;
      }
      $('modalBody').innerHTML = '<div class="modal-note">Memuat...</div>';
      try {
        const data = await requestJson('/api/files/read?path=' + encodeURIComponent(path));
        if (!data.ok) throw new Error(data.message || 'Gagal membaca file');
        if (currentFilePath !== path) return;
        currentFileContent = data.content || '';
        showFileView(name, currentFileContent);
      } catch (e) {
        if (currentFilePath === path) $('modalBody').innerHTML = `<div class="modal-note is-error">Error: ${esc(e.message)}</div>`;
      }
    }

    $('modalPreviewBtn').onclick = () => showMarkdownPreview(currentFileContent);
    $('modalCodeBtn').onclick = () => showCodeView($('modalFileName').textContent, currentFileContent);
    $('modalEditBtn').onclick = () => showFileEditor(currentFileContent);
    $('modalCancelBtn').onclick = () => showFileView($('modalFileName').textContent, currentFileContent);
    $('modalSaveBtn').onclick = async () => {
      const content = $('fileEditor')?.value ?? currentFileContent;
      const path = currentFilePath;
      $('modalSaveBtn').disabled = true;
      try {
        const data = await requestJson('/api/files/save', jsonPost({ path, content }));
        if (!data.ok) throw new Error(data.message || 'Gagal menyimpan');
        if (currentFilePath !== path) return;
        currentFileContent = content;
        showFileView($('modalFileName').textContent, currentFileContent);
      } catch (e) {
        notifyError('Gagal menyimpan', e.message);
      } finally {
        $('modalSaveBtn').disabled = false;
      }
    };

    let moveSourcePath = null;
    let moveCurrentPath = '.';

    function closeMoveModal() {
      $('moveModal').classList.add('hidden');
      moveSourcePath = null;
    }

    function moveRow(path, label, icon) {
      return `<button type="button" class="move-item" data-path="${esc(path)}"><i class="fa-solid ${icon}"></i><span>${esc(label)}</span></button>`;
    }

    async function loadMoveDir(path) {
      moveCurrentPath = path || moveCurrentPath || '.';
      $('movePathInput').value = moveCurrentPath;
      $('moveList').innerHTML = '<div class="move-item disabled">Memuat...</div>';
      try {
        const data = await requestJson('/api/files?path=' + encodeURIComponent(moveCurrentPath));
        if (!data.ok) throw new Error(data.message || 'Gagal');
        moveCurrentPath = data.path;
        $('movePathInput').value = moveCurrentPath;
        const rows = [];
        if (moveCurrentPath !== '/' && moveCurrentPath !== '.') rows.push(moveRow(parentPath(moveCurrentPath), '..', 'fa-turn-up'));
        (data.items || [])
          .filter((item) => item.isDirectory)
          .forEach((item) => rows.push(moveRow(joinPath(moveCurrentPath, item.name), item.name, 'fa-folder')));
        $('moveList').innerHTML = rows.join('') || '<div class="move-item disabled">Tidak ada folder</div>';
      } catch (e) {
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
      const to = targetPath(moveCurrentPath, moveSourcePath);
      if (to === moveSourcePath) return notify({ icon: 'info', title: 'Lokasi sama' });
      if (await fileAction('/api/files/rename', { from: moveSourcePath, to }, 'Gagal pindah')) closeMoveModal();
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
    let portsMeta = { publicIp: '', filterMode: 'all', shellPid: null, tunnelTools: {}, scope: 'all' };

    function portsEmpty(icon, text) {
      return `<div class="ports-empty"><i class="fa-solid ${icon}"></i><span>${esc(text)}</span></div>`;
    }

    function renderPorts(data) {
      // Semua port yang berjalan ditampilkan; pencarian hanya memfilter tampilan.
      const search = ($('portsSearch')?.value || '').trim();
      const list = allPorts.filter((port) => !search || String(port.port || '').includes(search));

      const cards = list.map((port) => {
        const href = port.publicUrl || port.url || '';
        const portText = esc(String(port.port || '-'));
        const viaLabel = port.via === 'serveo' ? 'Serveo.net' : port.via === 'ngrok' ? 'Ngrok' : port.via === 'direct' ? 'IP publik' : 'Tunnel';
        const viaIcon = port.via === 'serveo' ? 'fa-cloud' : port.via === 'ngrok' ? 'fa-arrow-up-right-from-square' : 'fa-globe';
        const badge = port.exposed
          ? `<span class="port-via"><i class="fa-solid ${viaIcon}"></i>${esc(viaLabel)}</span>`
          : '';
        const link = href
          ? `<div class="port-link">
              <a class="port-url" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="${esc(href)}">${esc(href)}</a>
              <button aria-label="Salin link port ${portText}" class="ports-icon-btn" data-copy="${esc(href)}" title="Salin link" type="button"><i class="fa-regular fa-copy"></i></button>
              <a aria-label="Buka link port ${portText}" class="ports-icon-btn" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="Buka link"><i class="fa-solid fa-arrow-up-right-from-square"></i></a>
            </div>`
          : '<span class="muted">-</span>';
        const stopBtn = port.localProject
          ? '<button class="btn btn-sm" data-stop-project-tunnel type="button"><i class="fa-solid fa-link-slash"></i> Disconnect project</button>'
          : port.tunnel
            ? `<button class="btn btn-sm" data-stop-tunnel="${portText}" type="button"><i class="fa-solid fa-circle-stop"></i> Hentikan tunnel</button>`
            : '';
        const removeBtn = port.exposed && !port.localProject
          ? `<button class="btn btn-sm btn-danger" data-remove-port="${portText}" type="button"><i class="fa-solid fa-trash"></i> Hapus</button>`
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
            <div class="port-row"><dt>Proses</dt><dd class="muted">${esc(port.process || '-')}</dd></div>
          </dl>
          ${foot}
        </article>`;
      }).join('');

      $('portsBody').innerHTML = cards || portsEmpty(
        'fa-network-wired',
        search ? `Tidak ada port yang cocok dengan "${search}".` : (data?.message || 'Tidak ada port yang berjalan.')
      );

      const mode = portsMeta.scope === 'all'
        ? 'semua sesi remote'
        : portsMeta.filterMode === 'session'
          ? `sesi terminal · PID ${portsMeta.shellPid}`
          : 'semua proses · sesi terminal belum aktif';
      const countText = search ? `${list.length} dari ${allPorts.length} port` : `${allPorts.length} port`;
      $('portsStatus').textContent = data?.message || `${countText} · ${mode}`;
    }

    async function loadPorts() {
      $('portsStatus').textContent = 'Memuat...';
      $('portsBody').innerHTML = portsEmpty('fa-spinner fa-spin', 'Memuat...');
      try {
        // Selalu ambil semua port yang berjalan di remote, tanpa filter sesi.
        const data = await requestJson('/api/ports?scope=all');
        if (!data.ok) throw new Error(data.message || 'Gagal memuat ports');
        allPorts = data.ports || [];
        portsLastData = data;
        portsMeta = {
          publicIp: data.publicIp || '',
          filterMode: data.filterMode || 'all',
          shellPid: data.shellPid || null,
          tunnelTools: data.tunnelTools || {},
          scope: data.scope || 'all'
        };
        renderPorts(data);
      } catch (e) {
        allPorts = [];
        portsLastData = null;
        $('portsBody').innerHTML = portsEmpty('fa-triangle-exclamation', 'Error: ' + e.message);
        $('portsStatus').textContent = 'Error';
      }
    }

    $('refreshPortsBtn').onclick = loadPorts;

    const portsSearchInput = $('portsSearch');
    if (portsSearchInput) {
      portsSearchInput.addEventListener('input', () => renderPorts(portsLastData || {}));
    }

    $('portsBody').addEventListener('click', async (e) => {
      const button = e.target.closest('[data-stop-project-tunnel]');
      if (!button) return;
      setBusy(button, true, 'Memutuskan...');
      try {
        const data = await requestJson('/api/ngrok/project/disconnect', { method: 'POST' });
        if (!data.ok) throw new Error(data.message || 'Gagal memutus Ngrok');
        await loadProjectNgrokStatus();
        await loadPorts();
        await notify({ icon: 'success', title: 'Tunnel project diputus', text: data.message, timer: 1600, showConfirmButton: false });
      } catch (error) {
        await notifyError('Gagal memutus Ngrok', error.message);
      }
    });

    $('addPortBtn').onclick = async () => {
      const tools = portsMeta.tunnelTools || {};
      const remoteTokenReady = Boolean(tools.ngrokToken);
      const { value, dismiss } = await Swal.fire({
        title: 'Tambah Port',
        html: `
          <div class="addport-form">
            <div class="addport-intro">
              <span class="addport-intro-icon"><i class="fa-solid fa-bolt"></i></span>
              <span class="addport-intro-copy"><strong>Publikasikan layanan server</strong><span>Link HTTPS Ngrok akan diteruskan ke port remote.</span></span>
            </div>
            <div class="addport-field">
              <div class="addport-field-head"><label class="addport-label" for="swalPortInput">Port layanan</label><span class="addport-range">TCP · 1-65535</span></div>
              <div class="addport-port-input"><i class="fa-solid fa-plug"></i><input id="swalPortInput" type="number" min="1" max="65535" placeholder="contoh: 8000" inputmode="numeric" autofocus></div>
            </div>
            <div class="addport-field">
              <div class="addport-field-head"><label class="addport-label" for="swalNgrokTokenInput">Ngrok Authtoken</label><span class="addport-range">Opsional</span></div>
              <input autocomplete="new-password" class="swal2-input addport-input" id="swalNgrokTokenInput" type="password" placeholder="${remoteTokenReady ? 'Kosongkan untuk memakai token di SSH' : 'Masukkan token atau atur token default di SSH'}">
            </div>
            <div class="addport-hint" id="swalNgrokHint"></div>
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
        confirmButtonText: 'Tambahkan',
        showCancelButton: true,
        cancelButtonText: 'Batal',
        allowOutsideClick: false,
        didOpen: () => {
          document.getElementById('swalNgrokHint').textContent = remoteTokenReady
            ? 'Token kosong memakai authtoken default yang tersimpan di server SSH.'
            : 'Token kosong hanya bisa dipakai jika authtoken sudah tersimpan di server SSH.';
        },
        preConfirm: () => {
          const port = Number(document.getElementById('swalPortInput').value);
          if (!port || !Number.isInteger(port) || port < 1 || port > 65535) {
            Swal.showValidationMessage('Port harus angka 1-65535');
            return false;
          }
          return { port, ngrokToken: document.getElementById('swalNgrokTokenInput').value.trim() };
        }
      });
      if (dismiss || !value) return;

      const addPortButton = $('addPortBtn');
      const addPortButtonHtml = addPortButton.innerHTML;
      addPortButton.disabled = true;
      addPortButton.innerHTML = '<i class="fa-solid fa-link"></i><span>Membuat link...</span>';

      try {
        const data = await requestJson('/api/ports/expose', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ port: value.port, via: 'ngrok', ngrokToken: value.ngrokToken })
        });
        if (!data.ok) throw new Error(data.message || 'Gagal menambah port');
        const viaName = 'Ngrok Tunnel';
        await notify({
          icon: 'success',
          title: 'Port ditambahkan',
          html: `<div class="swal2-detail">
            <div class="swal2-detail-row"><span>Port</span><b>${esc(String(data.port))}</b></div>
            <div class="swal2-detail-row"><span>Via</span><b>${esc(viaName)}</b></div>
            <div class="swal2-detail-row"><span>Link</span><b><a href="${esc(data.url)}" target="_blank" rel="noopener noreferrer">${esc(data.url)}</a></b></div>
          </div>`
        });
        await loadPorts();
      } catch (e) {
        const message = /metode link publik tidak valid/i.test(e.message)
          ? 'Server masih memakai versi provider lama. Restart npm run dev/VySSH, lalu muat ulang dashboard.'
          : e.message;
        await notifyError('Gagal menambah port', message);
      } finally {
        addPortButton.disabled = false;
        addPortButton.innerHTML = addPortButtonHtml;
      }
    };

    $('portsBody').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-remove-port]');
      if (!btn) return;
      const port = Number(btn.dataset.removePort);
      const confirm = await notify({
        icon: 'warning',
        title: 'Hapus port dari daftar publik?',
        text: `Link port ${port} akan dihapus dan tunnel terkait dihentikan. Proses di server tetap berjalan.`,
        showCancelButton: true,
        confirmButtonText: 'Hapus port',
        cancelButtonText: 'Batal',
        confirmButtonColor: '#e11d48'
      });
      if (!confirm.isConfirmed) return;

      try {
        const data = await requestJson('/api/ports/remove', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ port })
        });
        if (!data.ok) throw new Error(data.message || 'Gagal menghapus port');
        await notify({ icon: 'success', title: 'Port dihapus', text: data.message, timer: 1500, showConfirmButton: false });
        await loadPorts();
      } catch (err) {
        notifyError('Gagal menghapus port', err.message);
      }
    });

    $('portsBody').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-stop-tunnel]');
      if (!btn) return;
      const port = Number(btn.dataset.stopTunnel);
      const confirm = await notify({
        icon: 'warning',
        title: 'Hentikan tunnel?',
        text: `Link publik untuk port ${port} akan berhenti.`,
        showCancelButton: true,
        confirmButtonText: 'Hentikan',
        confirmButtonColor: '#e11d48',
        cancelButtonText: 'Batal'
      });
      if (!confirm.isConfirmed) return;
      try {
        const data = await requestJson('/api/ports/tunnel/stop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ port })
        });
        if (!data.ok) throw new Error(data.message || 'Gagal menghentikan tunnel');
        notify({ icon: 'success', title: 'Tunnel dihentikan', text: data.message, timer: 1500, showConfirmButton: false });
        await loadPorts();
      } catch (err) {
        notifyError('Gagal', err.message);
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
        notifyError('Gagal menyalin', 'Salin link secara manual.');
      }
    });

    // ── Logs ──────────────────────────────────────────────────────────────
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

      // Line chart yang menempel dan tumbuh dari bawah, seperti chart CPU/signal.
      const toPoints = (pick) => list.map((bucket, i) => {
        const value = Math.max(0, Number(pick(bucket)) || 0) / max;
        return {
          x: padX + (i / Math.max(1, list.length - 1)) * (width - padX * 2),
          y: padY + (1 - Math.min(1, value)) * (height - padY * 2)
        };
      });

      // Kurva bezier (Catmull-Rom) supaya garis halus seperti chart saham.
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

      $('logsMeta').textContent = `${data?.file || 'app.log'} · ${lines.length} baris dimuat`;
      $('logsCount').textContent = `${visible.length} baris`;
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
        : `<div class="logs-empty"><i class="fa-solid fa-${data?.message ? 'triangle-exclamation' : 'scroll'}"></i><span>${esc(data?.message || (logsFilter === 'all' ? 'Belum ada log.' : `Tidak ada log level ${logsFilter}.`))}</span></div>`;

      drawLogChart(data?.buckets);
    }

    async function loadLogs() {
      $('logsMeta').textContent = 'Memuat...';
      try {
        const limit = Number($('logsLimit')?.value || 200);
        const data = await requestJson(`/api/logs?lines=${limit}`);
        if (!data.ok) throw new Error(data.message || 'Gagal memuat log');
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
        title: 'Kosongkan log?',
        text: 'app.log akan dikosongkan. CLI (vyssh logs) juga ikut kosong karena membaca file yang sama.',
        showCancelButton: true,
        confirmButtonText: 'Clear logs',
        confirmButtonColor: '#e11d48',
        cancelButtonText: 'Batal'
      });
      if (!confirm.isConfirmed) return;
      try {
        const data = await requestJson('/api/logs/clear', jsonPost({}));
        if (!data.ok) throw new Error(data.message || 'Gagal mengosongkan log');
        notify({ icon: 'success', title: 'Log dikosongkan', text: data.message, timer: 1500, showConfirmButton: false });
        await loadLogs();
      } catch (err) {
        notifyError('Gagal clear log', err.message);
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
      const colors = { error: '#fda4c4', success: '#f5f5f5' };
      el.textContent = text || '';
      el.style.color = colors[type] || '';
    }

    function syncNoAuthUi() {
      const noAuth = $('setNoAuth').checked;
      $('setPass').disabled = noAuth;
      $('setKeyPath').disabled = noAuth;
    }

    async function loadSettings() {
      setSettingsMsg('Memuat settings...');
      try {
        const data = await requestJson('/api/settings');
        if (!data.ok) throw new Error(data.message || 'Gagal memuat settings');
        const settings = data.settings || {};
        $('setHost').value = settings.SSH_HOST || '';
        $('setPort').value = settings.SSH_PORT || '22';
        $('setUser').value = settings.SSH_USERNAME || '';
        $('setPass').value = settings.SSH_PASSWORD || '';
        $('setKeyPath').value = settings.SSH_PRIVATE_KEY_PATH || '';
        $('setNoAuth').checked = String(settings.SSH_NO_AUTH).toLowerCase() === 'true';
        $('setAppPort').value = settings.PORT || '3000';
        $('setApiKey').value = settings.ADMIN_API_KEY || '';
        ngrokTokenSaved = settings.NGROK_AUTHTOKEN === '***';
        $('setNgrokToken').value = '';
        $('setNgrokToken').placeholder = ngrokTokenSaved
          ? 'Token tersimpan · isi untuk mengganti'
          : 'Masukkan authtoken Ngrok';
        syncNoAuthUi();
        setSettingsMsg('Settings dimuat.', 'success');
        loadStatus();
        await loadProjectNgrokStatus();
      } catch (e) {
        setSettingsMsg('Error: ' + e.message, 'error');
      }
    }

    async function loadProjectNgrokStatus() {
      const data = await requestJson('/api/ngrok/project');
      if (!data.ok) throw new Error(data.message || 'Gagal memuat status Ngrok');
      const button = $('projectNgrokBtn');
      const link = $('projectNgrokUrl');
      if (data.connected) {
        $('projectNgrokStatus').textContent = `Dashboard terhubung · port ${data.port} · Basic Auth aktif`;
        link.href = data.url;
        link.textContent = data.url;
        link.classList.remove('hidden');
        button.classList.remove('btn-primary');
        button.classList.add('btn-danger');
        button.innerHTML = '<i class="fa-solid fa-link-slash"></i> <span>Disconnect</span>';
        button.dataset.connected = 'true';
        button.title = 'Putuskan Ngrok project';
      } else {
        $('projectNgrokStatus').textContent = 'Dashboard belum terhubung';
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
        ? '<i class="fa-solid fa-link-slash"></i> <span>Memutuskan...</span>'
        : '<i class="fa-solid fa-link"></i> <span>Menghubungkan...</span>';
      try {
        if (disconnect) {
          const data = await requestJson('/api/ngrok/project/disconnect', { method: 'POST' });
          if (!data.ok) throw new Error(data.message || 'Gagal memutus Ngrok');
          await loadProjectNgrokStatus();
          await loadPorts();
          await notify({ icon: 'success', title: 'Tunnel diputus', text: data.message, timer: 1600, showConfirmButton: false });
          return;
        }

        const data = await requestJson('/api/ngrok/project/connect', { method: 'POST' });
        if (!data.ok) throw new Error(data.message || 'Gagal menghubungkan Ngrok');
        await loadProjectNgrokStatus();
        await loadPorts();
        await notify({
          icon: 'success',
          title: 'Project terhubung ke Ngrok',
          html: `<div class="swal2-detail">
            <div class="swal2-detail-row"><span>URL publik</span><b><a href="${esc(data.url)}" rel="noopener noreferrer" target="_blank">${esc(data.url)}</a></b></div>
            <div class="swal2-detail-row"><span>Port project</span><b>${esc(String(data.port))}</b></div>
            <div class="swal2-detail-row"><span>Username</span><b>${esc(data.username)}</b></div>
            <div class="swal2-detail-row"><span>Password Basic Auth</span><b>${esc(data.password)}</b></div>
          </div>`
        });
      } catch (e) {
        await notifyError('Ngrok project gagal', e.message);
      } finally {
        button.disabled = false;
        await loadProjectNgrokStatus().catch(() => {});
      }
    }

    async function saveSettings() {
      const button = $('saveSettingsBtn');
      const ngrokToken = $('setNgrokToken').value.trim();
      setBusy(button, true, 'Menyimpan...');
      setSettingsMsg('Menyimpan dan menghubungkan SSH...');
      try {
        const data = await requestJson('/api/settings', jsonPost({
          SSH_HOST: $('setHost').value.trim(),
          SSH_PORT: $('setPort').value.trim(),
          SSH_USERNAME: $('setUser').value.trim(),
          SSH_PASSWORD: $('setPass').value,
          SSH_PRIVATE_KEY_PATH: $('setKeyPath').value.trim(),
          SSH_NO_AUTH: $('setNoAuth').checked ? 'true' : 'false',
          PORT: $('setAppPort').value.trim(),
          ADMIN_API_KEY: $('setApiKey').value.trim(),
          NGROK_AUTHTOKEN: ngrokToken || (ngrokTokenSaved ? '***' : '')
        }));
        if (!data.ok) throw new Error(data.message || 'Gagal menyimpan');
        if (ngrokToken) {
          ngrokTokenSaved = true;
          $('setNgrokToken').value = '';
        }
        $('setNgrokToken').placeholder = ngrokTokenSaved
          ? 'Token tersimpan · isi untuk mengganti'
          : 'Masukkan authtoken Ngrok';
        if (data.status) setStatusUi(data.status);
        setSettingsMsg(data.message || 'Tersimpan.', data.sshOk ? 'success' : 'error');
        await notify({
          icon: data.sshOk ? 'success' : 'warning',
          title: data.sshOk ? 'Terhubung' : 'Tersimpan',
          text: data.message || 'Settings disimpan',
          timer: data.sshOk ? 1500 : 3000,
          showConfirmButton: !data.sshOk
        });
      } catch (e) {
        setSettingsMsg('Error: ' + e.message, 'error');
        await notifyError('Gagal', e.message);
      } finally {
        setBusy(button, false);
      }
    }

    function authLabel(mode) {
      return ({ 'private-key': 'Private Key', 'password': 'Password', 'no-auth': 'No Auth (token)', 'none': 'Belum diisi' })[mode] || mode || '-';
    }

    async function testSshConnection() {
      const button = $('testConnBtn');
      setBusy(button, true, 'Menguji...');
      setSettingsMsg('Menguji koneksi SSH...');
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
          { label: 'Status', value: ok ? 'Terhubung' : 'Gagal', cls: ok ? 'is-ok' : 'is-error' },
          { label: 'Host', value: `${data.host || '-'}:${data.port || '-'}` },
          { label: 'User / Token', value: data.username || '-' },
          { label: 'Metode Auth', value: authLabel(data.authMode) },
          { label: 'Latency', value: data.latencyMs != null ? `${data.latencyMs} ms` : '-' },
          { label: 'Shell', value: ok ? (data.shellOk ? 'OK (exec)' : 'Terhubung') : '-' },
          { label: 'Waktu', value: new Date(data.timestamp || Date.now()).toLocaleString() }
        ];
        if (!ok && data.error) rows.push({ label: 'Error', value: data.error, cls: 'is-error' });

        setSettingsMsg(data.message || (ok ? 'Koneksi berhasil.' : 'Koneksi gagal.'), ok ? 'success' : 'error');
        await notify({
          icon: ok ? 'success' : 'error',
          title: ok ? 'Koneksi Berhasil' : 'Koneksi Gagal',
          html: `<div class="swal2-detail">${rows.map((r) => `<div class="swal2-detail-row ${r.cls || ''}"><span>${esc(r.label)}</span><b>${esc(r.value)}</b></div>`).join('')}</div>`,
          confirmButtonText: 'Tutup',
          confirmButtonColor: ok ? '#b8b8b8' : '#e11d48'
        });
      } catch (e) {
        setSettingsMsg('Error: ' + e.message, 'error');
        await notifyError('Koneksi Gagal', e.message);
      } finally {
        setBusy(button, false);
      }
    }

    async function resetSetup() {
      const result = await notify({ icon: 'warning', title: 'Reset setup?', text: 'Semua pengaturan koneksi akan dikosongkan.', showCancelButton: true, confirmButtonText: 'Reset', confirmButtonColor: '#e11d48' });
      if (!result.isConfirmed) return;
      const button = $('resetSettingsBtn');
      setBusy(button, true, 'Mereset...');
      setSettingsMsg('Mereset setup...');
      try {
        const data = await requestJson('/api/settings/reset', { method: 'POST' });
        if (!data.ok) throw new Error(data.message || 'Gagal reset');
        ['setHost', 'setPort', 'setUser', 'setPass', 'setKeyPath', 'setAppPort', 'setApiKey', 'setNgrokToken'].forEach((id) => { $(id).value = ''; });
        ngrokTokenSaved = false;
        $('setNgrokToken').placeholder = 'Masukkan authtoken Ngrok';
        $('setNoAuth').checked = false;
        syncNoAuthUi();
        if (data.status) setStatusUi(data.status);
        setSettingsMsg(data.message || 'Setup direset.', 'success');
        notify({ icon: 'success', title: 'Direset', text: data.message || 'Semua field dikosongkan', timer: 1500, showConfirmButton: false });
      } catch (e) {
        setSettingsMsg('Error: ' + e.message, 'error');
        notifyError('Gagal reset', e.message);
      } finally {
        setBusy(button, false);
      }
    }

    $('saveSettingsBtn').onclick = saveSettings;
    $('reloadSettingsBtn').onclick = loadSettings;
    $('testConnBtn').onclick = testSshConnection;
    $('resetSettingsBtn').onclick = resetSetup;
    $('projectNgrokBtn').onclick = toggleProjectNgrok;

    document.querySelectorAll('[data-toggle-secret]').forEach((button) => {
      button.onclick = () => {
        const input = $(button.dataset.toggleSecret);
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        button.querySelector('i').className = show ? 'fa-regular fa-eye-slash' : 'fa-regular fa-eye';
        button.setAttribute('aria-label', show ? 'Sembunyikan' : 'Tampilkan');
      };
    });
    $('setNoAuth').onchange = syncNoAuthUi;

    loadStatus();
    loadSystem();
    setInterval(loadStatus, 5000);
    setInterval(loadSystem, 10000);
    loadTerminalSessions()
      .then(() => connectTerminal(false))
      .catch((error) => setTermStatus(error.message || 'Gagal memuat sesi terminal', '#ef4444'));
