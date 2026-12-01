
const express = require("express");
const http = require("http");
const crypto = require("crypto");
const { Server } = require("socket.io");
const WebSocket = require("ws");

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  maxHttpBufferSize: 2 * 1024 * 1024,
  cors: { origin: "*" }
});

const wss = new WebSocket.Server({
  noServer: true,
  maxPayload: 2 * 1024 * 1024
});

const rooms = new Map();
const MAX_MESSAGES = 100;
const MAX_TEXT_LENGTH = 1000;
const MAX_AUDIO_LENGTH = 1400000;

function cleanName(value) {
  return String(value || "عضو")
    .trim()
    .slice(0, 25) || "عضو";
}

function getRoom(code) {
  if (!rooms.has(code)) {
    rooms.set(code, {
      members: new Map(),
      messages: new Map()
    });
  }

  return rooms.get(code);
}

function sendTo(client, event, data) {
  try {
    client.send(event, data);
  } catch (error) {
    console.error("Send error:", error.message);
  }
}

function broadcast(code, event, data) {
  const room = rooms.get(code);
  if (!room) return;

  for (const member of room.members.values()) {
    sendTo(member, event, data);
  }
}

function memberList(room) {
  return Array.from(room.members.values()).map(member => ({
    id: member.id,
    name: member.name
  }));
}

function updateMembers(code) {
  const room = rooms.get(code);
  if (!room) return;

  broadcast(code, "members", room.members.size);
  broadcast(code, "member-list", memberList(room));
}

function removeMember(client) {
  const code = client.room;
  if (!code) return;

  const room = rooms.get(code);

  client.room = null;

  if (!room) return;

  room.members.delete(client.id);

  for (const [id, message] of room.messages) {
    if (message.owner === client.id) {
      room.messages.delete(id);

      const event = message.type === "voice"
        ? "voice-deleted"
        : "message-deleted";

      broadcast(code, event, id);
    }
  }

  if (room.members.size === 0) {
    rooms.delete(code);
    return;
  }

  updateMembers(code);
}

function joinRoom(client, rawData) {
  const data = typeof rawData === "object" && rawData !== null
    ? rawData
    : { code: rawData };

  const code = String(data.code || "")
    .trim()
    .toUpperCase();

  if (!/^[A-Z0-9]{4,12}$/.test(code)) {
    sendTo(client, "error-message", "رمز الغرفة غير صحيح");
    return;
  }

  removeMember(client);

  client.name = cleanName(data.name);

  const room = getRoom(code);

  client.room = code;
  room.members.set(client.id, client);

  sendTo(client, "joined", {
    room: code,
    name: client.name,
    members: room.members.size,
    memberList: memberList(room),
    messages: Array.from(room.messages.values())
  });

  updateMembers(code);
}

function sendText(client, rawText) {
  const room = rooms.get(client.room);
  if (!room) return;

  const text = String(
    typeof rawText === "object" && rawText !== null
      ? rawText.text || ""
      : rawText || ""
  ).trim();

  if (!text || text.length > MAX_TEXT_LENGTH) return;

  const message = {
    id: crypto.randomUUID(),
    owner: client.id,
    name: client.name,
    type: "text",
    text,
    time: Date.now()
  };

  room.messages.set(message.id, message);

  while (room.messages.size > MAX_MESSAGES) {
    const oldestId = room.messages.keys().next().value;
    room.messages.delete(oldestId);
    broadcast(client.room, "message-deleted", oldestId);
  }

  broadcast(client.room, "new-message", message);
}

function sendVoice(client, data) {
  const room = rooms.get(client.room);
  if (!room || !data || typeof data.audio !== "string") return;

  if (
    data.audio.length < 20 ||
    data.audio.length > MAX_AUDIO_LENGTH
  ) {
    sendTo(client, "error-message", "حجم التسجيل غير مقبول");
    return;
  }

  const message = {
    id: crypto.randomUUID(),
    owner: client.id,
    name: client.name,
    type: "voice",
    audio: data.audio,
    mimeType: String(data.mimeType || "audio/webm").slice(0, 60),
    time: Date.now()
  };

  room.messages.set(message.id, message);

  while (room.messages.size > MAX_MESSAGES) {
    const oldestId = room.messages.keys().next().value;
    room.messages.delete(oldestId);
    broadcast(client.room, "voice-deleted", oldestId);
  }

  broadcast(client.room, "new-voice", message);
}

function handleEvent(client, event, data) {
  switch (event) {
    case "join-room":
      joinRoom(client, data);
      break;

    case "send-text":
      sendText(client, data);
      break;

    case "send-voice":
      sendVoice(client, data);
      break;

    case "leave-room":
      removeMember(client);
      sendTo(client, "left-room", true);
      break;

    case "set-name":
      if (client.room) {
        const room = rooms.get(client.room);
        if (!room) return;

        client.name = cleanName(data);
        room.members.set(client.id, client);
        updateMembers(client.room);
      }
      break;

    case "ping":
      sendTo(client, "pong", Date.now());
      break;
  }
}

/* Socket.IO connection */

io.on("connection", socket => {
  const client = {
    id: socket.id,
    name: "عضو",
    room: null,
    send: (event, data) => socket.emit(event, data)
  };

  socket.on("join-room", data => {
    handleEvent(client, "join-room", data);
  });

  socket.on("send-text", data => {
    handleEvent(client, "send-text", data);
  });

  socket.on("send-voice", data => {
    handleEvent(client, "send-voice", data);
  });

  socket.on("leave-room", () => {
    handleEvent(client, "leave-room");
  });

  socket.on("set-name", name => {
    handleEvent(client, "set-name", name);
  });

  socket.on("disconnect", () => {
    removeMember(client);
  });
});

/* Direct WebSocket connection for Roblox */

server.on("upgrade", (request, socket, head) => {
  let pathname;

  try {
    pathname = new URL(
      request.url,
      "http://localhost"
    ).pathname;
  } catch {
    socket.destroy();
    return;
  }

  if (pathname !== "/delta") {
    socket.destroy();
    return;
  }

  wss.handleUpgrade(request, socket, head, ws => {
    wss.emit("connection", ws, request);
  });
});

wss.on("connection", ws => {
  const client = {
    id: crypto.randomUUID(),
    name: "عضو",
    room: null,
    send: (event, data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          event,
          data
        }));
      }
    }
  };

  ws.on("message", raw => {
    try {
      const packet = JSON.parse(raw.toString());

      if (
        !packet ||
        typeof packet.event !== "string"
      ) {
        return;
      }

      handleEvent(client, packet.event, packet.data);
    } catch (error) {
      sendTo(client, "error-message", "صيغة الرسالة غير صحيحة");
    }
  });

  ws.on("close", () => {
    removeMember(client);
  });

  ws.on("error", error => {
    console.error("WebSocket error:", error.message);
    removeMember(client);
  });

  sendTo(client, "server-ready", {
    service: "MAFIA BLACK VOICE",
    version: "2.0"
  });
});

/* Status */

app.get("/status", (req, res) => {
  res.json({
    status: "online",
    service: "MAFIA BLACK VOICE",
    version: "2.0",
    rooms: rooms.size
  });
});

app.get("/", (req, res) => {
  res.send("MAFIA BLACK VOICE SERVER ONLINE");
});

/* Start */

const PORT = Number(process.env.PORT) || 5000;

server.listen(PORT, "0.0.0.0", () => {
  console.log(
    "MAFIA BLACK VOICE started on port " + PORT
  );
});
