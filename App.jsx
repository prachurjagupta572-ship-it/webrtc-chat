// App.jsx
import React, { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';

const SIGNALING_SERVER = 'http://localhost:4000';

const RTC_CONFIGURATION = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
  ]
};

export default function App() {
  const [socket, setSocket] = useState(null);
  const [connected, setConnected] = useState(false);
  const [roomCode, setRoomCode] = useState('');
  const [joined, setJoined] = useState(false);
  const [messages, setMessages] = useState([]);
  const [inputMsg, setInputMsg] = useState('');
  const [participants, setParticipants] = useState([]);
  const [youId, setYouId] = useState(null);

  const localVideoRef = useRef();
  const videosRef = useRef({});
  const pcsRef = useRef({});
  const localStreamRef = useRef(null);

  useEffect(() => {
    const s = io(SIGNALING_SERVER, { transports: ['websocket'] });
    setSocket(s);

    s.on('connect', () => {
      setConnected(true);
      console.log('connected', s.id);
    });

    s.on('disconnect', () => {
      setConnected(false);
    });

    s.on('signal', async (payload) => {
      const { from, to, type, sdp, candidate } = payload;
      if (to !== s.id) return;

      if (type === 'offer') {
        const pc = createPeerConnection(from, s);
        await pc.setRemoteDescription(new RTCSessionDescription(sdp));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        s.emit('signal', { to: from, from: s.id, type: 'answer', sdp: pc.localDescription });
      } else if (type === 'answer') {
        const pc = pcsRef.current[from];
        if (pc) await pc.setRemoteDescription(new RTCSessionDescription(sdp));
      } else if (type === 'candidate') {
        const pc = pcsRef.current[from];
        if (pc && candidate) await pc.addIceCandidate(candidate);
      }
    });

    s.on('chat_message', (payload) => {
      setMessages((prev) => [...prev, payload]);
    });

    s.on('participant_joined', ({ id }) => {
      setParticipants((prev) => (prev.includes(id) ? prev : [...prev, id]));
    });

    s.on('participant_left', ({ id }) => {
      setParticipants((prev) => prev.filter((p) => p !== id));
      cleanupPeer(id);
    });

    return () => {
      s.disconnect();
    };
  }, []);

  async function startLocalStream() {
    if (localStreamRef.current) return localStreamRef.current;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    localStreamRef.current = stream;
    if (localVideoRef.current) localVideoRef.current.srcObject = stream;
    return stream;
  }

  function createPeerConnection(remoteId, socketInstance) {
    if (pcsRef.current[remoteId]) return pcsRef.current[remoteId];
    const pc = new RTCPeerConnection(RTC_CONFIGURATION);
    pcsRef.current[remoteId] = pc;

    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getTracks()) {
        pc.addTrack(track, localStreamRef.current);
      }
    }

    pc.onicecandidate = (evt) => {
      if (evt.candidate) {
        socketInstance.emit('signal', { to: remoteId, from: socketInstance.id, type: 'candidate', candidate: evt.candidate });
      }
    };

    pc.ontrack = (evt) => {
      let v = videosRef.current[remoteId];
      if (!v) {
        const video = document.createElement('video');
        video.autoplay = true;
        video.playsInline = true;
        video.srcObject = evt.streams[0];
        video.dataset.peer = remoteId;
        videosRef.current[remoteId] = video;

        const container = document.getElementById('remote-videos');
        const tile = document.createElement('div');
        tile.className = 'video-tile';
        tile.id = `tile-${remoteId}`;
        tile.appendChild(video);
        container.appendChild(tile);
      }
    };

    pc.onconnectionstatechange = () => {
      if (['failed', 'disconnected', 'closed'].includes(pc.connectionState)) {
        cleanupPeer(remoteId);
      }
    };

    return pc;
  }

  function cleanupPeer(remoteId) {
    const pc = pcsRef.current[remoteId];
    if (pc) pc.close();
    delete pcsRef.current[remoteId];
    const video = videosRef.current[remoteId];
    if (video && video.parentNode) video.parentNode.remove();
    delete videosRef.current[remoteId];
  }

  async function handleCreateRoom() {
    if (!socket) return;
    await startLocalStream();
    socket.emit('create_room', null, (res) => {
      if (res && res.ok) {
        setRoomCode(res.code);
        setParticipants(res.participants);
        setYouId(res.you);
        setJoined(true);
      } else alert('Could not create room');
    });
  }

  async function handleJoinRoom() {
    if (!socket) return;
    if (!roomCode) return alert('Enter room code');
    await startLocalStream();
    socket.emit('join_room', roomCode, async (res) => {
      if (res && res.ok) {
        setParticipants(res.participants);
        setYouId(res.you);
        setJoined(true);

        for (const remoteId of res.participants) {
          if (remoteId === res.you) continue;
          const pc = createPeerConnection(remoteId, socket);
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          socket.emit('signal', { to: remoteId, from: socket.id, type: 'offer', sdp: pc.localDescription });
        }
      } else alert(res?.error || 'Could not join room');
    });
  }

  function sendMessage() {
    if (!socket || !roomCode) return;
    const payload = { code: roomCode, text: inputMsg, from: youId, ts: Date.now() };
    socket.emit('chat_message', payload);
    setMessages((prev) => [...prev, payload]);
    setInputMsg('');
  }

  function leaveRoom() {
    if (!socket) return;
    socket.emit('leave_room', roomCode, () => {});
    setJoined(false);
    setRoomCode('');
    setParticipants([]);
    setYouId(null);
    for (const id of Object.keys(pcsRef.current)) cleanupPeer(id);
    if (localStreamRef.current) {
      for (const t of localStreamRef.current.getTracks()) t.stop();
      localStreamRef.current = null;
    }
    const container = document.getElementById('remote-videos');
    if (container) container.innerHTML = '';
  }

  return (
    <div className="app">
      <div className="header">
        <h2>Chat + Video Rooms</h2>
        <div className="small">Signaling: {connected ? 'connected' : 'disconnected'}</div>
      </div>

      {!joined ? (
        <>
          <div className="controls">
            <button className="btn" onClick={handleCreateRoom}>Create Room</button>
            <input className="input" placeholder="Enter 6-digit code" value={roomCode} onChange={(e) => setRoomCode(e.target.value)} />
            <button className="btn secondary" onClick={handleJoinRoom}>Join Room</button>
          </div>
        </>
      ) : (
        <>
          <div style={{ marginBottom: 8 }}>
            <strong>Room:</strong> {roomCode} &nbsp; <button className="btn secondary" onClick={leaveRoom}>Leave</button>
          </div>

          <div className="room-area">
            <div style={{ flex: 1 }}>
              <div className="video-tile">
                <video ref={localVideoRef} autoPlay muted playsInline />
              </div>
              <div id="remote-videos" className="video-grid"></div>
            </div>

            <div className="chat">
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                <strong>Chat</strong>
                <div className="small">{participants.length} users</div>
              </div>
              <div className="chat-messages">
                {messages.map((m, i) => (
                  <div key={i}>
                    <div className="small">{m.from === youId ? 'You' : m.from}</div>
                    <div>{m.text}</div>
                  </div>
                ))}
              </div>
              <div className="chat-input">
                <input className="input" placeholder="Message" value={inputMsg} onChange={(e) => setInputMsg(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && sendMessage()} />
                <button className="btn" onClick={sendMessage}>Send</button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
