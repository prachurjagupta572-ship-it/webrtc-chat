// server/server.js
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

const PORT = process.env.PORT || 4000;

// In-memory rooms: { [code]: Set(socketId) }
const rooms = new Map();

function generate6DigitCode() {
  // numeric 6-digit. Ensure uniqueness while small number of rooms.
  let tries = 0;
  while (tries < 1000) {
    const code = Math.floor(100000 + Math.random() * 900000).toString();
    if (!rooms.has(code)) return code;
    tries++;
  }
  // fallback (extremely unlikely)
  return Date.now().toString().slice(-6);
}

io.on('connection', (socket) => {
  console.log('socket connected', socket.id);

  socket.on('create_room', (_, ack) => {
    const code = generate6DigitCode();
    rooms.set(code, new Set([socket.id]));
    socket.join(code);
    // reply with room code and current participant list
    ack && ack({ ok: true, code, participants: [socket.id], you: socket.id });
    console.log(`room ${code} created by ${socket.id}`);
  });

  socket.on('join_room', (code, ack) => {
    const room = rooms.get(code);
    if (!room) {
      return ack && ack({ ok: false, error: 'Room not found' });
    }
    // Optionally limit room size
    if (room.size >= 20) {
      return ack && ack({ ok: false, error: 'Room is full' });
    }
    room.add(socket.id);
    socket.join(code);

    // notify joining client with list of participants
    const participants = Array.from(room);
    ack && ack({ ok: true, code, participants, you: socket.id });

    // notify others that a new participant joined
    socket.to(code).emit('participant_joined', { id: socket.id });
    console.log(`${socket.id} joined room ${code}`);
  });

  // Signaling messages for WebRTC (directed)
  // payload = { to: remoteSocketId, from, type, sdp?, candidate? }
  socket.on('signal', (payload) => {
    const { to } = payload;
    if (!to) return;
    io.to(to).emit('signal', payload);
  });

  // Chat messages broadcast to room
  // payload: { code, text, from, name? }
  socket.on('chat_message', (payload) => {
    const { code } = payload;
    if (!code) return;
    io.in(code).emit('chat_message', payload);
  });

  socket.on('leave_room', (code, ack) => {
    const room = rooms.get(code);
    if (room) {
      room.delete(socket.id);
      socket.leave(code);
      socket.to(code).emit('participant_left', { id: socket.id });
      if (room.size === 0) rooms.delete(code);
    }
    ack && ack({ ok: true });
  });

  socket.on('disconnect', () => {
    // remove from any rooms
    for (const [code, set] of rooms.entries()) {
      if (set.has(socket.id)) {
        set.delete(socket.id);
        socket.to(code).emit('participant_left', { id: socket.id });
        if (set.size === 0) rooms.delete(code);
      }
    }
    console.log('socket disconnected', socket.id);
  });
});

app.get('/', (req, res) => {
  res.send('Signaling server running');
});

server.listen(PORT, () => {
  console.log(`Server listening on ${PORT}`);
});
