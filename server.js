
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  maxHttpBufferSize: 2 * 1024 * 1024,
  cors: {
    origin: "*"
  }
});

app.use(express.static("public"));

const rooms = new Map();

function getRoom(code) {
  if (!rooms.has(code)) {
    rooms.set(code, {
      members: new Map(),
      messages: new Map()
    });
  }
  return rooms.get(code);
}

function removeMember(socket) {
  const code = socket.data.room;
  if (!code) return;

  const room = rooms.get(code);
  if (!room) return;

  room.members.delete(socket.id);

  for (const [id, message] of room.messages) {
    if (message.owner === socket.id) {
      room.messages.delete(id);
      io.to(code).emit("voice-deleted", id);
    }
  }

  socket.leave(code);
  socket.data.room = null;

  io.to(code).emit("members", room.members.size);

  if (room.members.size === 0) {
    rooms.delete(code);
  }
}

io.on("connection", socket => {

  socket.on("join-room", rawCode => {
    const code = String(rawCode || "")
      .trim()
      .toUpperCase();

    if (!/^[A-Z0-9]{4,12}$/.test(code)) {
      socket.emit("error-message", "رمز الغرفة غير صحيح");
      return;
    }

    removeMember(socket);

    const room = getRoom(code);

    room.members.set(socket.id, {
      name: "عضو"
    });

    socket.data.room = code;
    socket.join(code);

    socket.emit("joined", {
      room: code,
      messages: Array.from(room.messages.values())
    });

    io.to(code).emit("members", room.members.size);
  });

  socket.on("send-text", rawText => {
    const code = socket.data.room;
    const room = rooms.get(code);

    if (!room) return;

    const text = String(rawText || "").trim();

    if (!text || text.length > 1000) return;

    const message = {
      id: `${Date.now()}-${Math.random()}`,
      owner: socket.id,
      type: "text",
      text,
      time: Date.now()
    };

    room.messages.set(message.id, message);

    io.to(code).emit("new-message", message);
  });

  socket.on("send-voice", data => {
    const code = socket.data.room;
    const room = rooms.get(code);

    if (!room || !data) return;
    if (typeof data.audio !== "string") return;
    if (data.audio.length < 20 ||
        data.audio.length > 1400000) return;

    const message = {
      id: `${Date.now()}-${Math.random()}`,
      owner: socket.id,
      type: "voice",
      audio: data.audio,
      time: Date.now()
    };

    room.messages.set(message.id, message);
    io.to(code).emit("new-voice", message);
  });

  socket.on("disconnect", () => {
    removeMember(socket);
  });
});

app.get("/status", (req, res) => {
  res.json({
    status: "online",
    service: "MAFIA BLACK VOICE"
  });
});

const PORT = Number(process.env.PORT) || 5000;

server.listen(PORT, "0.0.0.0", () => {
  console.log("MAFIA BLACK VOICE started on port " + PORT);
});
