/**
 * MEETN5 — app.js
 * WebRTC P2P with Echo Cancellation, Latency Evaluation, Chat
 */

'use strict';

/* ============================================================
   1. CONFIG
   ============================================================ */

const WS_URL = location.protocol === 'https:'
  ? `wss://${location.host}`
  : `ws://${location.host}`;

/** ICE servers (STUN only — no TURN cost) */
const ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' }
  ]
};

/** Audio constraints — Echo Cancellation, Noise Suppression, AGC */
const AUDIO_CONSTRAINTS = {
  echoCancellation: true,   // AEC
  noiseSuppression: true,   // ANS
  autoGainControl:  true,   // AGC
  sampleRate:       48000,
  channelCount:     1
};

const VIDEO_CONSTRAINTS = {
  width:     { ideal: 1280, max: 1920 },
  height:    { ideal: 720,  max: 1080 },
  frameRate: { ideal: 30 }
};

/* ============================================================
   2. STATE
   ============================================================ */

let ws              = null;
let myPeerId        = genId();
let myName          = 'User';
let currentRoom     = null;
let localStream     = null;
let remoteStream    = null;
let pc              = null;   // RTCPeerConnection
let remotePeerId    = null;
let remoteName      = 'Đối phương';

// Media toggles
let micOn    = true;
let camOn    = true;
let screenOn = false;
let chatOpen = false;

// Timing
let meetStart       = null;
let timerTick       = null;
let statsTick       = null;
let pingTick        = null;

// Latency
let pingTs          = 0;
let latSamples      = [];
let prevBytes       = 0;
let prevStatsTime   = 0;

/* ============================================================
   3. UTILITIES
   ============================================================ */

function genId() {
  return Math.random().toString(36).slice(2, 8)
       + Math.random().toString(36).slice(2, 8);
}

function genRoomId() {
  const words = ['meet','call','link','sync','wave','talk','live','zoom'];
  const w = words[Math.floor(Math.random() * words.length)];
  const n = Math.floor(Math.random() * 9000) + 1000;
  return `${w}-${n}`;
}

function initials(name) {
  return (name || 'U').slice(0, 2).toUpperCase();
}

/** Show toast notification */
function toast(text, type = 'info', ms = 3500) {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = text;
  document.getElementById('toast-wrap').appendChild(el);
  setTimeout(() => el.remove(), ms);
}

/** Copy text to clipboard */
function copyText(text) {
  navigator.clipboard.writeText(text)
    .then(() => toast('📋 Đã copy!', 'success'))
    .catch(() => toast('Không thể copy', 'error'));
}

/* ============================================================
   4. WS STATUS UI
   ============================================================ */

function setWsUi(state) {
  const pill  = document.getElementById('ws-pill');
  const label = document.getElementById('ws-label');
  const map   = {
    connected:    'Kết nối',
    connecting:   'Đang kết nối…',
    disconnected: 'Offline',
    error:        'Lỗi'
  };
  pill.className  = `ws-pill ${state}`;
  label.textContent = map[state] || state;
}

/* ============================================================
   5. TIMER
   ============================================================ */

function startTimer() {
  meetStart = Date.now();
  timerTick = setInterval(() => {
    const s   = Math.floor((Date.now() - meetStart) / 1000);
    const m   = Math.floor(s / 60);
    const sec = s % 60;
    document.getElementById('meet-timer').textContent =
      String(m).padStart(2, '0') + ':' + String(sec).padStart(2, '0');
  }, 1000);
}

function stopTimer() {
  clearInterval(timerTick);
  document.getElementById('meet-timer').textContent = '00:00';
}

/* ============================================================
   6. WEBSOCKET
   ============================================================ */

function connectWS(onReady) {
  setWsUi('connecting');
  ws = new WebSocket(WS_URL);

  ws.onopen = () => {
    setWsUi('connected');
    startPingLoop();
    onReady && onReady();
  };

  ws.onclose = () => {
    setWsUi('disconnected');
    stopPingLoop();
  };

  ws.onerror = () => setWsUi('error');

  ws.onmessage = evt => {
    let msg;
    try { msg = JSON.parse(evt.data); } catch { return; }
    handleSignal(msg);
  };
}

function wsSend(obj) {
  if (ws && ws.readyState === WebSocket.OPEN)
    ws.send(JSON.stringify(obj));
}

/* ============================================================
   7. PING / LATENCY (WebSocket RTT)
   ============================================================ */

function startPingLoop() {
  pingTick = setInterval(() => {
    pingTs = Date.now();
    wsSend({ type: 'ping', timestamp: pingTs });
  }, 2000);
}

function stopPingLoop() { clearInterval(pingTick); }

/* ============================================================
   8. SIGNALING HANDLER
   ============================================================ */

async function handleSignal(msg) {
  switch (msg.type) {

    // Server tells us who's already in the room
    case 'room-info': {
      if (msg.peers && msg.peers.length > 0) {
        const peer = msg.peers[0];
        remotePeerId = peer.peerId;
        remoteName   = peer.displayName;
        await createPC();
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        wsSend({ type: 'offer', targetPeerId: remotePeerId, sdp: offer });
      }
      break;
    }

    case 'peer-joined': {
      remotePeerId = msg.peerId;
      remoteName   = msg.displayName;
      updateRemoteNameUI();
      updatePeerCount(msg.peerCount);
      toast(`🎉 ${msg.displayName} đã tham gia`, 'success');
      break;
    }

    case 'peer-left': {
      toast(`👋 ${msg.displayName} đã rời phòng`, 'warn');
      updatePeerCount(msg.peerCount);
      showWaiting(true);
      document.getElementById('tile-remote').classList.add('hidden');
      if (pc) { pc.close(); pc = null; }
      remotePeerId  = null;
      remoteStream  = null;
      stopStatsTick();
      resetStats();
      break;
    }

    case 'offer': {
      remotePeerId = msg.fromPeerId;
      await createPC();
      await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      wsSend({ type: 'answer', targetPeerId: remotePeerId, sdp: answer });
      showWaiting(false);
      showRemoteTile();
      updateRemoteNameUI();
      break;
    }

    case 'answer': {
      await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
      showWaiting(false);
      showRemoteTile();
      break;
    }

    case 'ice-candidate': {
      if (pc && msg.candidate) {
        try { await pc.addIceCandidate(new RTCIceCandidate(msg.candidate)); }
        catch (e) { console.warn('[ICE]', e.message); }
      }
      break;
    }

    case 'pong': {
      const rtt = Date.now() - msg.timestamp;
      latSamples.push(rtt);
      if (latSamples.length > 20) latSamples.shift();
      break;
    }

    case 'chat': {
      appendChat(msg.displayName, msg.message, false);
      if (!chatOpen) toast(`💬 ${msg.displayName}: ${msg.message}`, 'info', 4000);
      break;
    }
  }
}

/* ============================================================
   9. PEER CONNECTION
   ============================================================ */

async function createPC() {
  if (pc) pc.close();

  pc = new RTCPeerConnection(ICE_CONFIG);

  // Add local tracks
  if (localStream) {
    localStream.getTracks().forEach(t => pc.addTrack(t, localStream));
  }

  // ICE
  pc.onicecandidate = evt => {
    if (evt.candidate)
      wsSend({ type: 'ice-candidate', targetPeerId: remotePeerId, candidate: evt.candidate });
  };

  // Connection state
  pc.onconnectionstatechange = () => {
    const s = pc.connectionState;
    console.log('[RTC] state:', s);
    if (s === 'connected') {
      toast('✅ Kết nối P2P thành công!', 'success');
      startStatsTick();
    } else if (s === 'failed') {
      toast('⚠️ Kết nối P2P thất bại', 'error');
    }
  };

  // Remote track
  pc.ontrack = evt => {
    if (!remoteStream) {
      remoteStream = new MediaStream();
      document.getElementById('vid-remote').srcObject = remoteStream;
    }
    remoteStream.addTrack(evt.track);
    if (evt.track.kind === 'video') {
      document.getElementById('camoff-remote').classList.remove('active');
    }
  };
}

/* ============================================================
   10. MEDIA (getUserMedia)
   ============================================================ */

async function getMedia() {
  try {
    localStream = await navigator.mediaDevices.getUserMedia({
      audio: AUDIO_CONSTRAINTS,
      video: VIDEO_CONSTRAINTS
    });
    document.getElementById('vid-local').srcObject = localStream;
    document.getElementById('camoff-local').classList.remove('active');
    document.getElementById('aec-badge').style.display = 'block';
    return true;
  } catch (err) {
    console.warn('[Media] full fail, try audio only:', err);
    try {
      localStream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO_CONSTRAINTS });
      document.getElementById('camoff-local').classList.add('active');
      toast('Chỉ có âm thanh (không tìm thấy camera)', 'warn');
      return true;
    } catch (err2) {
      toast('Không thể truy cập camera/mic: ' + err2.message, 'error');
      return false;
    }
  }
}

/* ============================================================
   11. STATS (WebRTC getStats + WS latency)
   ============================================================ */

function startStatsTick() {
  statsTick = setInterval(collectStats, 2500);
}

function stopStatsTick() { clearInterval(statsTick); }

async function collectStats() {
  if (!pc) return;
  try {
    const report = await pc.getStats();
    let rtt = null, jitter = null, loss = null, bytesIn = null, res = null;
    const now = Date.now();

    report.forEach(s => {
      if (s.type === 'inbound-rtp' && s.kind === 'audio') {
        jitter = s.jitter != null ? Math.round(s.jitter * 1000) : null;
        loss   = s.packetsLost ?? null;
      }
      if (s.type === 'inbound-rtp' && s.kind === 'video') {
        bytesIn = s.bytesReceived ?? null;
        if (s.frameWidth && s.frameHeight) res = `${s.frameWidth}×${s.frameHeight}`;
      }
      if (s.type === 'candidate-pair' && s.state === 'succeeded') {
        rtt = s.currentRoundTripTime != null
          ? Math.round(s.currentRoundTripTime * 1000) : null;
      }
    });

    // Bitrate (kbps)
    let bitrate = '--';
    if (bytesIn != null && prevBytes > 0 && prevStatsTime > 0) {
      const elapsed = (now - prevStatsTime) / 1000;
      const kbps    = Math.round((bytesIn - prevBytes) * 8 / elapsed / 1000);
      bitrate = kbps > 1000 ? (kbps / 1000).toFixed(1) + ' Mbps' : kbps + ' kbps';
    }
    if (bytesIn != null) prevBytes = bytesIn;
    prevStatsTime = now;

    // WS latency avg
    const wsLat = latSamples.length
      ? Math.round(latSamples.reduce((a, b) => a + b, 0) / latSamples.length)
      : null;

    renderStats({ rtt, wsLat, jitter, loss, bitrate, res });
  } catch (e) {
    console.warn('[Stats]', e);
  }
}

function renderStats({ rtt, wsLat, jitter, loss, bitrate, res }) {
  const lat = rtt ?? wsLat;

  setText('st-lat',    lat    != null ? lat    : '--');
  setText('st-rtt',    rtt    != null ? rtt    : '--');
  setText('st-jitter', jitter != null ? jitter : '--');
  setText('st-loss',   loss   != null ? loss   : '--');
  setText('st-bitrate', bitrate);
  setText('st-res',    res ?? '--');

  // Latency badge on remote tile
  if (lat != null) {
    const badge = document.getElementById('latency-badge');
    badge.textContent = lat + ' ms';
    badge.className = 'latency-badge ' +
      (lat < 100 ? 'good' : lat < 250 ? 'mid' : 'bad');
  }

  // Signal bars quality
  const bars = document.getElementById('sig-bars');
  const pktLoss = loss || 0;
  const latVal  = lat  || 0;
  bars.className = 'sig-bars ' +
    (latVal < 80  && pktLoss === 0 ? 'good' :
     latVal < 200 && pktLoss < 5  ? 'fair' : 'poor');
}

function resetStats() {
  ['st-lat','st-rtt','st-jitter','st-loss','st-bitrate','st-res'].forEach(id => setText(id, '--'));
  document.getElementById('latency-badge').textContent = '-- ms';
  document.getElementById('latency-badge').className   = 'latency-badge';
  document.getElementById('sig-bars').className = 'sig-bars';
}

/* ============================================================
   12. SCREEN SHARE
   ============================================================ */

async function toggleScreen() {
  if (!screenOn) {
    try {
      const screen   = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      const vidTrack = screen.getVideoTracks()[0];
      // Replace track in PC
      if (pc) {
        const sender = pc.getSenders().find(s => s.track?.kind === 'video');
        if (sender) sender.replaceTrack(vidTrack);
      }
      document.getElementById('vid-local').srcObject = screen;
      screenOn = true;
      setCtrlBtn('btn-screen', false);
      document.getElementById('btn-screen').textContent = '🛑';
      toast('📺 Đang chia sẻ màn hình', 'info');
      vidTrack.onended = () => { screenOn = true; toggleScreen(); }; // auto restore
    } catch (e) {
      toast('Không thể chia sẻ màn hình', 'error');
    }
  } else {
    // Restore camera track
    const camTrack = localStream?.getVideoTracks()[0];
    if (camTrack && pc) {
      const sender = pc.getSenders().find(s => s.track?.kind === 'video');
      if (sender) sender.replaceTrack(camTrack);
    }
    document.getElementById('vid-local').srcObject = localStream;
    screenOn = false;
    setCtrlBtn('btn-screen', true);
    document.getElementById('btn-screen').textContent = '🖥️';
  }
}

/* ============================================================
   13. CHAT
   ============================================================ */

function appendChat(name, text, own) {
  const wrap = document.getElementById('chat-msgs');
  const div  = document.createElement('div');
  div.className = 'chat-msg' + (own ? ' own' : '');
  div.innerHTML = `<div class="chat-msg-name">${own ? 'Bạn' : name}</div>
                   <div class="chat-msg-text">${text}</div>`;
  wrap.appendChild(div);
  wrap.scrollTop = wrap.scrollHeight;
}

function sendChat() {
  const inp  = document.getElementById('chat-input');
  const text = inp.value.trim();
  if (!text || !currentRoom) return;
  wsSend({ type: 'chat', message: text });
  appendChat(myName, text, true);
  inp.value = '';
}

/* ============================================================
   14. ENTER / LEAVE ROOM
   ============================================================ */

async function enterRoom(roomId) {
  currentRoom = roomId;

  const ok = await getMedia();
  if (!ok) return;

  // Update local name display
  document.getElementById('name-local').textContent = myName;
  document.getElementById('avatar-local').textContent = initials(myName);

  // Lobby → Meeting
  document.getElementById('lobby').style.display = 'none';
  document.getElementById('meeting').classList.add('active');
  document.getElementById('room-pill').textContent  = roomId;

  const shareUrl = `${location.origin}?room=${roomId}`;
  document.getElementById('share-url').textContent = shareUrl;

  startTimer();
  showWaiting(true);

  connectWS(() => {
    wsSend({ type: 'join', roomId, peerId: myPeerId, displayName: myName });
  });
}

async function leaveRoom() {
  // Stop media
  localStream?.getTracks().forEach(t => t.stop());
  localStream = null;

  // Close peer connection
  pc?.close(); pc = null;

  // Close WebSocket
  ws?.close(); ws = null;

  // Stop timers
  stopTimer();
  stopStatsTick();
  stopPingLoop();

  // Reset UI
  document.getElementById('meeting').classList.remove('active');
  document.getElementById('lobby').style.display = '';
  document.getElementById('tile-remote').classList.add('hidden');
  document.getElementById('vid-local').srcObject  = null;
  document.getElementById('vid-remote').srcObject = null;
  document.getElementById('chat-msgs').innerHTML  = '';
  document.getElementById('aec-badge').style.display = 'none';

  showWaiting(true);
  resetStats();
  setWsUi('disconnected');

  // Reset state
  currentRoom  = null;
  remotePeerId = null;
  remoteStream = null;
  latSamples   = [];
  prevBytes    = 0;
  prevStatsTime = 0;
}

/* ============================================================
   15. UI HELPERS
   ============================================================ */

function setText(id, val) {
  const el = document.getElementById(id);
  if (el) el.textContent = val;
}

function showWaiting(show) {
  document.getElementById('wait-overlay').style.display = show ? 'flex' : 'none';
}

function showRemoteTile() {
  document.getElementById('tile-remote').classList.remove('hidden');
}

function updateRemoteNameUI() {
  document.getElementById('name-remote').textContent   = remoteName;
  document.getElementById('avatar-remote').textContent = initials(remoteName);
}

function updatePeerCount(n) {
  document.getElementById('peer-count').textContent = n + ' người';
}

function setCtrlBtn(id, isOn) {
  const btn = document.getElementById(id);
  btn.className = 'ctrl-btn ' + (isOn ? 'on' : 'off');
}

/* ============================================================
   16. EVENT LISTENERS
   ============================================================ */

// ── Lobby ─────────────────────────────────────────────────

document.getElementById('btn-create').addEventListener('click', () => {
  myName = document.getElementById('inp-name').value.trim() || 'Người dùng';
  enterRoom(genRoomId());
});

document.getElementById('btn-join').addEventListener('click', () => {
  const room = document.getElementById('inp-room').value.trim();
  if (!room) { toast('Vui lòng nhập Room ID', 'error'); return; }
  myName = document.getElementById('inp-name').value.trim() || 'Người dùng';
  enterRoom(room);
});

// Enter key on room input
document.getElementById('inp-room').addEventListener('keydown', e => {
  if (e.key === 'Enter') document.getElementById('btn-join').click();
});

// ── Meeting controls ───────────────────────────────────────

document.getElementById('btn-mic').addEventListener('click', () => {
  micOn = !micOn;
  localStream?.getAudioTracks().forEach(t => t.enabled = micOn);
  setCtrlBtn('btn-mic', micOn);
  document.getElementById('btn-mic').textContent = micOn ? '🎤' : '🔇';
});

document.getElementById('btn-cam').addEventListener('click', () => {
  camOn = !camOn;
  localStream?.getVideoTracks().forEach(t => t.enabled = camOn);
  setCtrlBtn('btn-cam', camOn);
  document.getElementById('btn-cam').textContent = camOn ? '📹' : '📷';
  document.getElementById('camoff-local').classList.toggle('active', !camOn);
});

document.getElementById('btn-screen').addEventListener('click', toggleScreen);

document.getElementById('btn-end').addEventListener('click', leaveRoom);

document.getElementById('btn-chat').addEventListener('click', () => {
  chatOpen = !chatOpen;
  document.getElementById('chat-side').classList.toggle('open', chatOpen);
  setCtrlBtn('btn-chat', !chatOpen);
});

document.getElementById('btn-chat-close').addEventListener('click', () => {
  chatOpen = false;
  document.getElementById('chat-side').classList.remove('open');
  setCtrlBtn('btn-chat', true);
});

document.getElementById('btn-chat-send').addEventListener('click', sendChat);
document.getElementById('chat-input').addEventListener('keydown', e => {
  if (e.key === 'Enter') sendChat();
});

// ── Invite / share ─────────────────────────────────────────

document.getElementById('btn-invite').addEventListener('click', () => {
  copyText(`${location.origin}?room=${currentRoom}`);
});

document.getElementById('btn-copy-share').addEventListener('click', () => {
  copyText(`${location.origin}?room=${currentRoom}`);
});

/* ============================================================
   17. AUTO-JOIN FROM URL ?room=xxx
   ============================================================ */

window.addEventListener('DOMContentLoaded', () => {
  const params = new URLSearchParams(location.search);
  const room   = params.get('room');
  if (room) {
    document.getElementById('inp-room').value = room;
    toast(`🔗 Sắp tham gia phòng: ${room}`, 'info');
  }
});
