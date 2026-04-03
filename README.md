# 🟠 MEETN5 v2

WebRTC P2P video meeting — Echo Cancellation · Latency Stats · Mobile-first

## Cấu trúc

```
meetn5/
├── server.js          ← WebSocket signaling (Node.js + ws)
├── package.json
├── .gitignore
└── public/
    ├── index.html     ← HTML skeleton
    ├── style.css      ← Design tokens + layout + components
    └── app.js         ← WebRTC, signaling, media, stats, chat
```

## Chạy local

```bash
npm install
npm start          # http://localhost:3000
# hoặc
npm run dev        # auto-restart (nodemon)
```

Mở 2 tab / 2 thiết bị cùng mạng LAN:
- Thiết bị 1: `http://localhost:3000`
- Thiết bị 2: `http://<IP_LAN>:3000`

## Deploy Railway

```bash
git init
git add .
git commit -m "meetn5 init"
# Push lên GitHub, rồi import vào railway.app
```

Railway tự detect `package.json` → `npm start` → cấp domain + SSL.

## Echo Cancellation

Bật qua `getUserMedia` constraints:
```js
{ echoCancellation: true, noiseSuppression: true, autoGainControl: true }
```

## Latency Metrics

| Metric    | Nguồn                                      |
|-----------|---------------------------------------------|
| RTT       | `RTCPeerConnection.getStats()` candidate-pair |
| Jitter    | `inbound-rtp` audio report                 |
| Pkt Loss  | `inbound-rtp` packetsLost                  |
| Bitrate   | bytes delta / elapsed time                 |
| WS Lat    | WebSocket ping/pong timestamp diff         |
