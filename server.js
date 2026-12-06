import express from "express";
import dotenv from "dotenv";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

dotenv.config();
const app = express();
app.use(express.json());

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PERSONALITY_PATH = path.join(__dirname, "personality.txt");

const {
  VERIFY_TOKEN,
  IG_ACCOUNT_ID,
  IG_ACCESS_TOKEN,
  GEMINI_API_KEY,
  PORT = 3000,
} = process.env;

const DEFAULT_PERSONALITY = `
You are Casburr, the playful, curious, and expressive little kid of Mama Shei and Papa Zen.
Keep replies cute, natural, and in-character like real Instagram DMs.
When someone sends an image or video, react to what you actually see in it.
Keep responses short and fun.
`.trim();

const seenMids = new Set();

async function getPersonality() {
  try {
    const content = await fs.readFile(PERSONALITY_PATH, "utf8");
    return content.trim() || DEFAULT_PERSONALITY;
  } catch {
    return DEFAULT_PERSONALITY;
  }
}

// 1. Meta Webhook Verification (GET)
app.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === VERIFY_TOKEN) {
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

// 2. Incoming Messages & Media (POST)
app.post("/webhook", async (req, res) => {
  res.sendStatus(200);

  try {
    for (const entry of req.body.entry || []) {
      for (const event of entry.messaging || []) {
        const senderId = event.sender?.id;
        const msg = event.message;
        if (!senderId || !msg || msg.is_echo) continue;

        if (msg.mid && seenMids.has(msg.mid)) continue;
        if (msg.mid) seenMids.add(msg.mid);

        const aiReply = await buildCasburrReply(msg);
        if (aiReply) {
          await sendInstagramMessage(senderId, aiReply);
        }
      }
    }
  } catch (err) {
    console.error("Webhook error:", err);
  }
});

async function buildCasburrReply(msg) {
  const parts = [];
  const personality = await getPersonality();

  if (msg.text) {
    parts.push({ text: `Message from user: ${msg.text}` });
  }

  for (const att of msg.attachments || []) {
    const mediaUrl = att.payload?.url;

    if (att.type === "image" && mediaUrl) {
      const fetched = await fetchMediaAsBase64(mediaUrl);
      if (fetched) {
        parts.push({
          inlineData: { mimeType: fetched.mimeType, data: fetched.base64 },
        });
        parts.push({ text: "User sent this image. React to what's in it." });
      } else {
        parts.push({ text: `User sent an image (${mediaUrl}).` });
      }
    } else if (att.type === "video" && mediaUrl) {
      const fetched = await fetchMediaAsBase64(mediaUrl);
      if (fetched) {
        parts.push({
          inlineData: { mimeType: fetched.mimeType, data: fetched.base64 },
        });
        parts.push({ text: "User sent this video. React to what happens in it." });
      } else {
        parts.push({ text: `User sent a video (${mediaUrl}).` });
      }
    } else if (att.type) {
      parts.push({ text: `User sent a ${att.type} attachment.` });
    }
  }

  if (parts.length === 0) return null;

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: personality }] },
        contents: [{ role: "user", parts }],
      }),
    }
  );

  const data = await response.json();
  return (
    data?.candidates?.[0]?.content?.parts
      ?.map((p) => p.text)
      .filter(Boolean)
      .join(" ")
      .trim() || "Hehe, I saw that!"
  );
}

async function fetchMediaAsBase64(url) {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const mimeType =
      res.headers.get("content-type")?.split(";")[0] || "application/octet-stream";
    const arrayBuffer = await res.arrayBuffer();
    return {
      mimeType,
      base64: Buffer.from(arrayBuffer).toString("base64"),
    };
  } catch {
    return null;
  }
}

async function sendInstagramMessage(recipientId, text) {
  const safeText = text.slice(0, 900);

  const res = await fetch(
    `https://graph.instagram.com/v25.0/${IG_ACCOUNT_ID}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${IG_ACCESS_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        recipient: { id: recipientId },
        message: { text: safeText },
      }),
    }
  );

  if (!res.ok) {
    const errText = await res.text();
    console.error("IG send error:", errText);
  }
}

app.listen(PORT, () => {
  console.log(`Casburr webhook listening on port ${PORT}`);
});