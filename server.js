import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { URL, fileURLToPath } from "node:url";
import { EdgeTTS } from "node-edge-tts";
import ffmpegPath from "ffmpeg-static";

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, "public");
const OUTPUT_DIR = path.resolve(process.env.OUTPUT_DIR || path.join(ROOT, "output"));
const CACHE_DIR = path.join(OUTPUT_DIR, ".tts_cache");
const MAX_TEXT_LENGTH = Number(process.env.MAX_TEXT_LENGTH || 8000);
const EDGE_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const VOICES_URL =
  "https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/voices/list" +
  `?trustedclienttoken=${EDGE_TOKEN}`;

const zh = {
  femaleMixed: "\u82f1\u4e2d\u5973\u58f0",
  maleMixed: "\u82f1\u4e2d\u7537\u58f0",
  femaleBritish: "\u82f1\u5f0f\u5973\u58f0",
  maleBritish: "\u82f1\u5f0f\u7537\u58f0",
  balanced: "\u5e73\u8861\u6a21\u5f0f",
  slow: "\u6162\u901f\u8ddf\u8bfb",
  clear: "\u6e05\u6670\u6717\u8bfb",
  shortPause: "\u77ed\u505c\u987f",
  mediumPause: "\u4e2d\u505c\u987f",
  longPause: "\u957f\u505c\u987f",
  complete: "\u5b8c\u6574\u6a21\u677f\uff1a\u5355\u8bcd + \u91ca\u4e49 + \u4f8b\u53e5 + \u7ffb\u8bd1",
  recite: "\u80cc\u8bf5\u6a21\u677f\uff1a\u5355\u8bcd + \u4f8b\u53e5 + \u7ffb\u8bd1",
  selfTest: "\u82f1\u6587\u81ea\u6d4b\uff1a\u5355\u8bcd + \u82f1\u6587\u91ca\u4e49 + \u4f8b\u53e5",
  wordsOnly: "\u5355\u8bcd\u6a21\u677f\uff1a\u53ea\u8bfb\u5355\u8bcd + \u62fc\u8bfb",
  plain: "\u539f\u6587\u6717\u8bfb"
};

const voiceProfiles = {
  [zh.femaleMixed]: { english: "en-US-JennyNeural", chinese: "zh-CN-XiaoxiaoNeural" },
  [zh.maleMixed]: { english: "en-US-GuyNeural", chinese: "zh-CN-YunxiNeural" },
  [zh.femaleBritish]: { english: "en-GB-SoniaNeural", chinese: "zh-CN-XiaoxiaoNeural" },
  [zh.maleBritish]: { english: "en-GB-RyanNeural", chinese: "zh-CN-YunxiNeural" }
};

const modes = {
  balanced: { label: zh.balanced, rateOffset: 0 },
  slow: { label: zh.slow, rateOffset: -8 },
  clear: { label: zh.clear, rateOffset: -4 }
};

const pauses = {
  short: { label: zh.shortPause, ms: 350 },
  medium: { label: zh.mediumPause, ms: 700 },
  long: { label: zh.longPause, ms: 1200 }
};

const templates = {
  complete: zh.complete,
  recite: zh.recite,
  selfTest: zh.selfTest,
  wordsOnly: zh.wordsOnly,
  plain: zh.plain
};

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".ico": "image/x-icon"
};

const MAX_PORT_ATTEMPTS = 20;
const JOB_TTL_MS = 10 * 60 * 1000;
const jobs = new Map();

async function requestHandler(req, res) {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host}`);

    if (req.method === "GET" && url.pathname === "/health") {
      return json(res, { ok: true });
    }

    if (req.method === "GET" && url.pathname === "/api/options") {
      return json(res, {
        voiceProfiles,
        modes,
        pauses,
        templates,
        outputDir: OUTPUT_DIR
      });
    }

    if (req.method === "GET" && url.pathname === "/api/voices") {
      return json(res, await listVoices());
    }

    if (req.method === "POST" && url.pathname === "/api/synthesize") {
      const body = await readJson(req);
      if (body.async) {
        const job = createJob(body);
        return json(res, {
          ok: true,
          jobId: job.id,
          statusUrl: `/api/jobs/${job.id}`
        });
      }
      const result = await synthesizeRequest(body);
      return json(res, result);
    }

    if (req.method === "GET" && url.pathname.startsWith("/api/jobs/")) {
      const id = decodeURIComponent(url.pathname.slice("/api/jobs/".length));
      const job = jobs.get(id);
      if (!job) return json(res, { error: "任务不存在或已过期。" }, 404);
      return json(res, serializeJob(job));
    }

    if (req.method === "POST" && url.pathname === "/api/cache/clear") {
      await fs.rm(CACHE_DIR, { force: true, recursive: true });
      return json(res, { ok: true });
    }

    if (req.method === "GET" && url.pathname.startsWith("/audio/")) {
      const file = safeJoin(OUTPUT_DIR, decodeURIComponent(url.pathname.slice(7)));
      if (!file) return notFound(res);
      return sendFile(res, file);
    }

    if (req.method === "GET") {
      const target = url.pathname === "/" ? "/index.html" : url.pathname;
      const file = safeJoin(PUBLIC_DIR, decodeURIComponent(target.slice(1)));
      if (!file) return notFound(res);
      return sendFile(res, file);
    }

    res.writeHead(405, { Allow: "GET, POST" });
    res.end("Method Not Allowed");
  } catch (error) {
    console.error(error);
    json(res, { error: error.message || "Server error" }, 500);
  }
}

listenWithFallback(PORT);

function listenWithFallback(port, attempts = 0) {
  const server = http.createServer(requestHandler);

  server.once("error", (error) => {
    if (error.code === "EADDRINUSE" && attempts < MAX_PORT_ATTEMPTS) {
      const nextPort = port + 1;
      console.warn(`Port ${port} is in use, trying ${nextPort}...`);
      server.close();
      listenWithFallback(nextPort, attempts + 1);
      return;
    }
    throw error;
  });

  server.listen(port, HOST, () => {
    const hostForBrowser = HOST === "0.0.0.0" ? "127.0.0.1" : HOST;
    console.log(`TTS Studio running at http://${hostForBrowser}:${port}`);
  });
}

function createJob(body) {
  const id = crypto.randomBytes(12).toString("hex");
  const job = {
    id,
    state: "queued",
    progress: 0,
    message: "已加入生成队列。",
    result: null,
    error: null,
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
  jobs.set(id, job);

  queueMicrotask(async () => {
    try {
      updateJob(job, { state: "running", progress: 1, message: "正在准备文本..." });
      const result = await synthesizeRequest(body, (progress, message) => {
        updateJob(job, { progress, message });
      });
      updateJob(job, {
        state: "done",
        progress: 100,
        message: "生成完成。",
        result
      });
    } catch (error) {
      updateJob(job, {
        state: "error",
        progress: 0,
        message: "生成失败。",
        error: error.message || "Server error"
      });
    }
  });

  setTimeout(() => jobs.delete(id), JOB_TTL_MS).unref?.();
  return job;
}

function updateJob(job, patch) {
  Object.assign(job, patch, { updatedAt: Date.now() });
}

function serializeJob(job) {
  return {
    ok: true,
    id: job.id,
    state: job.state,
    progress: job.progress,
    message: job.message,
    result: job.result,
    error: job.error
  };
}

async function synthesizeRequest(body, onProgress = () => {}) {
  const text = String(body.text || "").trim();
  if (!text) throw new Error("\u8bf7\u8f93\u5165\u8981\u8f6c\u6362\u7684\u6587\u5b57\u3002");
  if (text.length > MAX_TEXT_LENGTH) {
    throw new Error(`\u6587\u672c\u8fc7\u957f\uff0c\u6700\u591a\u652f\u6301 ${MAX_TEXT_LENGTH} \u4e2a\u5b57\u7b26\u3002`);
  }

  const safeName = sanitizeFilename(String(body.outputName || "tts_output.mp3"));
  const filename = safeName.toLowerCase().endsWith(".mp3") ? safeName : `${safeName}.mp3`;
  const preview = Boolean(body.preview);
  const outputName = preview ? `_tts_preview_${Date.now()}.mp3` : filename;
  const outputPath = path.join(OUTPUT_DIR, outputName);
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
  onProgress(5, "正在解析文本...");

  const profile = voiceProfiles[body.voiceProfile] || voiceProfiles[zh.femaleMixed];
  const rate = normalizeRate(body.rate || "-6%", modes[body.mode]?.rateOffset || 0);
  const pause = pauses[body.pause]?.ms ?? pauses.short.ms;
  const template = templates[body.template] ? body.template : "complete";
  const segments = buildSegments(text, {
    template,
    spellWords: Boolean(body.spellWords),
    pause
  });
  const cacheKey = hash(JSON.stringify({ segments, profile, rate }));
  const cachePath = path.join(CACHE_DIR, `${cacheKey}.mp3`);

  if (body.useCache !== false) {
    try {
      await fs.copyFile(cachePath, outputPath);
      onProgress(100, "已从缓存读取音频。");
      return {
        ok: true,
        cached: true,
        file: outputName,
        url: `/audio/${encodeURIComponent(outputName)}`
      };
    } catch {
      // Cache miss.
    }
  }

  onProgress(8, "正在生成语音片段...");
  const audio = await synthesizeSegments(segments, profile, rate, onProgress);
  onProgress(96, "正在保存 MP3...");
  await fs.writeFile(outputPath, audio);
  if (body.useCache !== false) {
    await fs.mkdir(CACHE_DIR, { recursive: true });
    await fs.writeFile(cachePath, audio);
  }
  onProgress(100, "生成完成。");

  return {
    ok: true,
    cached: false,
    file: outputName,
    url: `/audio/${encodeURIComponent(outputName)}`
  };
}

function buildSegments(input, options) {
  if (options.template === "plain") {
    return splitMixedText(input, options.pause);
  }

  const entries = parseVocabulary(input);
  if (!entries.length) {
    return splitMixedText(input, options.pause);
  }

  const segments = [];
  for (const entry of entries) {
    addEnglish(segments, entry.word);
    if (options.spellWords) {
      addEnglish(segments, spellWord(entry.word));
      addEnglish(segments, entry.word);
    }
    addBreak(segments, options.pause);

    if (options.template === "wordsOnly") continue;

    if (options.template === "complete" && entry.meaning) {
      addChinese(segments, entry.meaning);
      addBreak(segments, options.pause);
    }

    if (options.template === "selfTest" && entry.englishMeaning) {
      addEnglish(segments, entry.englishMeaning);
      addBreak(segments, options.pause);
    }

    if (["complete", "recite", "selfTest"].includes(options.template) && entry.example) {
      addEnglish(segments, entry.example);
      addBreak(segments, options.pause);
    }

    if (["complete", "recite"].includes(options.template) && entry.translation) {
      addChinese(segments, entry.translation);
      addBreak(segments, options.pause);
    }

    addBreak(segments, options.pause * 2);
  }

  return segments;
}

function parseVocabulary(input) {
  const lines = input.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const entries = [];
  let current = null;

  for (const line of lines) {
    const example = line.match(/^(\u4f8b\u53e5|example)[:\uff1a]\s*(.+)$/i);
    const translation = line.match(/^(\u7ffb\u8bd1|translation)[:\uff1a]\s*(.+)$/i);
    if (example && current) {
      current.example = example[2].trim();
      continue;
    }
    if (translation && current) {
      current.translation = translation[2].trim();
      continue;
    }

    const wordLine = line.match(/^([A-Za-z][A-Za-z '-]*)(?:\s+\/[^/]+\/)?\s*(.*)$/);
    if (wordLine) {
      current = {
        word: wordLine[1].trim(),
        meaning: normalizePartOfSpeech(wordLine[2].trim()),
        englishMeaning: pickEnglishMeaning(wordLine[2])
      };
      entries.push(current);
    }
  }

  return entries;
}

function splitMixedText(text, pause) {
  const pieces = text
    .replace(/\r\n/g, "\n")
    .split(/(\n+|[\u3002\uff01\uff1f!?;\uff1b])/)
    .map((part) => part.trim())
    .filter(Boolean);
  const segments = [];
  for (const piece of pieces) {
    if (/^\n+$/.test(piece)) {
      addBreak(segments, pause);
    } else if (/[\u3400-\u9fff]/.test(piece)) {
      addChinese(segments, piece);
    } else {
      addEnglish(segments, piece);
    }
  }
  return segments;
}

function addEnglish(segments, text) {
  if (text) segments.push({ lang: "english", text: String(text).trim() });
}

function addChinese(segments, text) {
  if (text) segments.push({ lang: "chinese", text: String(text).trim() });
}

function addBreak(segments, ms) {
  segments.push({ breakMs: Math.max(100, Math.min(3000, Number(ms) || 350)) });
}

function spellWord(word) {
  return word.replace(/[^A-Za-z]/g, "").split("").join(", ");
}

function pickEnglishMeaning(text) {
  const value = String(text || "").trim();
  return /[\u3400-\u9fff]/.test(value) ? "" : value;
}

function normalizePartOfSpeech(text) {
  return String(text || "")
    .replace(/\bpron\.\s*/gi, "\u4ee3\u8bcd ")
    .replace(/\bvi\.\s*/gi, "\u4e0d\u53ca\u7269\u52a8\u8bcd ")
    .replace(/\bvt\.\s*/gi, "\u53ca\u7269\u52a8\u8bcd ")
    .replace(/\badj\.\s*/gi, "\u5f62\u5bb9\u8bcd ")
    .replace(/\badv\.\s*/gi, "\u526f\u8bcd ")
    .replace(/\bprep\.\s*/gi, "\u4ecb\u8bcd ")
    .replace(/\bconj\.\s*/gi, "\u8fde\u8bcd ")
    .replace(/\binterj\.\s*/gi, "\u611f\u53f9\u8bcd ")
    .replace(/\bart\.\s*/gi, "\u51a0\u8bcd ")
    .replace(/\bnum\.\s*/gi, "\u6570\u8bcd ")
    .replace(/\bn\.\s*/gi, "\u540d\u8bcd ")
    .replace(/\bv\.\s*/gi, "\u52a8\u8bcd ")
    .replace(/\s+/g, " ")
    .trim();
}

async function synthesizeSegments(segments, profile, rate, onProgress = () => {}) {
  const workDir = path.join(os.tmpdir(), `tts-${crypto.randomBytes(12).toString("hex")}`);
  const files = [];
  const totalUnits = Math.max(1, segments.length + 1);
  let completedUnits = 0;

  try {
    await fs.mkdir(workDir, { recursive: true });

    for (const [index, segment] of segments.entries()) {
      const filePath = path.join(workDir, `${String(index).padStart(4, "0")}.mp3`);
      if (segment.breakMs) {
        onProgress(scaleProgress(completedUnits, totalUnits), `正在添加停顿 ${index + 1}/${segments.length}...`);
        await createSilenceMp3(filePath, segment.breakMs);
      } else if (segment.text) {
        const voice = segment.lang === "chinese" ? profile.chinese : profile.english;
        onProgress(scaleProgress(completedUnits, totalUnits), `正在生成语音 ${index + 1}/${segments.length}...`);
        const tts = new EdgeTTS({
          voice,
          lang: voiceToLang(voice),
          outputFormat: "audio-24khz-48kbitrate-mono-mp3",
          rate,
          timeout: 120000
        });
        await tts.ttsPromise(segment.text, filePath);
      } else {
        continue;
      }
      files.push(filePath);
      completedUnits += 1;
      onProgress(scaleProgress(completedUnits, totalUnits), `已完成 ${completedUnits}/${segments.length} 个片段。`);
    }

    if (!files.length) throw new Error("\u8bed\u97f3\u670d\u52a1\u6ca1\u6709\u8fd4\u56de\u97f3\u9891\u3002");

    const outputPath = path.join(workDir, "merged.mp3");
    onProgress(92, "正在合并音频...");
    await mergeMp3Files(files, outputPath);
    onProgress(95, "音频合并完成。");
    return await fs.readFile(outputPath);
  } finally {
    await fs.rm(workDir, { force: true, recursive: true });
  }
}

function scaleProgress(completedUnits, totalUnits) {
  return Math.min(90, 10 + Math.round((completedUnits / totalUnits) * 80));
}

function voiceToLang(voice) {
  if (voice.startsWith("zh-")) return "zh-CN";
  if (voice.startsWith("en-GB")) return "en-GB";
  return "en-US";
}

async function listVoices() {
  const response = await fetch(VOICES_URL, {
    headers: { "User-Agent": "Mozilla/5.0" }
  });
  if (!response.ok) throw new Error("\u65e0\u6cd5\u83b7\u53d6\u5728\u7ebf\u97f3\u8272\u5217\u8868\u3002");
  return response.json();
}

function normalizeRate(value, offset) {
  const match = String(value).match(/[+-]?\d+/);
  const base = match ? Number(match[0]) : -6;
  const rate = Math.max(-50, Math.min(50, base + offset));
  return `${rate >= 0 ? "+" : ""}${rate}%`;
}

function sanitizeFilename(value) {
  const cleaned = value.replace(/[<>:"/\\|?*\x00-\x1F]/g, "_").trim();
  return cleaned || "tts_output.mp3";
}

function hash(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

async function createSilenceMp3(filePath, ms) {
  const duration = Math.max(0.1, Number(ms) / 1000);
  await runFfmpeg([
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=24000:cl=mono",
    "-t",
    duration.toFixed(3),
    "-q:a",
    "9",
    "-acodec",
    "libmp3lame",
    "-ar",
    "24000",
    "-ac",
    "1",
    "-y",
    filePath
  ]);
}

async function mergeMp3Files(files, outputPath) {
  const listPath = path.join(path.dirname(outputPath), "concat.txt");
  const list = files.map((file) => `file '${file.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`).join("\n");
  await fs.writeFile(listPath, list, "utf8");
  await runFfmpeg([
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    listPath,
    "-acodec",
    "libmp3lame",
    "-ar",
    "24000",
    "-ac",
    "1",
    "-b:a",
    "48k",
    "-y",
    outputPath
  ]);
}

function runFfmpeg(args) {
  if (!ffmpegPath) {
    return Promise.reject(new Error("ffmpeg-static is unavailable."));
  }

  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, ["-hide_banner", "-loglevel", "error", ...args], {
      windowsHide: true
    });
    let stderr = "";

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(stderr.trim() || `ffmpeg exited with code ${code}`));
      }
    });
  });
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function sendFile(res, file) {
  try {
    const data = await fs.readFile(file);
    const type = mimeTypes[path.extname(file).toLowerCase()] || "application/octet-stream";
    res.writeHead(200, {
      "Content-Type": type,
      "Content-Length": data.length,
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store"
    });
    res.end(data);
  } catch (error) {
    if (error.code === "ENOENT") return notFound(res);
    throw error;
  }
}

function safeJoin(base, target) {
  const file = path.resolve(base, target);
  const root = path.resolve(base);
  return file === root || file.startsWith(root + path.sep) ? file : null;
}

function json(res, data, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function notFound(res) {
  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Not Found");
}
