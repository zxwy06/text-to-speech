const $ = (selector) => document.querySelector(selector);

const presets = {
  complete: { template: "complete", pause: "short", spellWords: false, mode: "balanced" },
  recite: { template: "recite", pause: "medium", spellWords: true, mode: "balanced" },
  selfTest: { template: "selfTest", pause: "short", spellWords: false, mode: "balanced" },
  wordsOnly: { template: "wordsOnly", pause: "medium", spellWords: true, mode: "balanced" }
};

const rateValues = ["-20%", "-12%", "-8%", "-6%", "0%", "+8%", "+15%"];
let activeAudioUrl = "";
let pollTimer = null;

init().catch((error) => setStatus(error.message, true));

async function init() {
  const options = await getJson("/api/options");
  fillSelect("#template", options.templates);
  fillSelect("#pause", Object.fromEntries(Object.entries(options.pauses).map(([key, value]) => [key, value.label])));
  fillSelect("#mode", Object.fromEntries(Object.entries(options.modes).map(([key, value]) => [key, value.label])));
  fillSelect("#voiceProfile", Object.fromEntries(Object.keys(options.voiceProfiles).map((key) => [key, key])));
  fillSelect("#rate", Object.fromEntries(rateValues.map((value) => [value, value])));

  $("#template").value = "complete";
  $("#pause").value = "short";
  $("#mode").value = "balanced";
  $("#voiceProfile").value = "英中女声";
  $("#rate").value = "-6%";
  setProgress(0);

  document.querySelectorAll(".preset").forEach((button) => {
    button.addEventListener("click", () => applyPreset(button.dataset.preset));
  });
  $("#preview").addEventListener("click", () => synthesize(true));
  $("#generate").addEventListener("click", () => synthesize(false));
  $("#clearCache").addEventListener("click", clearCache);
}

function fillSelect(selector, values) {
  const select = $(selector);
  select.innerHTML = "";
  for (const [value, label] of Object.entries(values)) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    select.append(option);
  }
}

function applyPreset(name) {
  const preset = presets[name];
  if (!preset) return;
  $("#template").value = preset.template;
  $("#pause").value = preset.pause;
  $("#spellWords").checked = preset.spellWords;
  $("#mode").value = preset.mode;
  setStatus(`已应用预设：${document.querySelector(`[data-preset="${name}"]`).textContent}`);
}

async function synthesize(preview) {
  const text = preview ? getPreviewText() : $("#text").value.trim();
  if (!text) {
    setStatus("请输入要转换的文字。", true);
    return;
  }

  clearPollTimer();
  setBusy(true);
  setProgress(1);
  setStatus(preview ? "正在创建试听任务 ..." : "正在创建生成任务 ...");
  $("#downloadLink").hidden = true;

  try {
    const job = await postJson("/api/synthesize", {
      async: true,
      text,
      preview,
      template: $("#template").value,
      pause: $("#pause").value,
      mode: $("#mode").value,
      voiceProfile: $("#voiceProfile").value,
      rate: $("#rate").value,
      spellWords: $("#spellWords").checked,
      useCache: $("#useCache").checked,
      outputName: $("#outputName").value
    });

    await pollJob(job.statusUrl, preview);
  } catch (error) {
    setProgress(0);
    setStatus(error.message, true);
    setBusy(false);
  }
}

function pollJob(statusUrl, preview) {
  return new Promise((resolve) => {
    const tick = async () => {
      try {
        const job = await getJson(statusUrl);
        setProgress(job.progress || 0);
        setStatus(job.message || "正在生成 ...");

        if (job.state === "done") {
          clearPollTimer();
          handleResult(job.result, preview);
          setBusy(false);
          resolve();
          return;
        }

        if (job.state === "error") {
          clearPollTimer();
          setProgress(0);
          setStatus(job.error || "生成失败。", true);
          setBusy(false);
          resolve();
          return;
        }
      } catch (error) {
        clearPollTimer();
        setProgress(0);
        setStatus(error.message, true);
        setBusy(false);
        resolve();
        return;
      }

      pollTimer = window.setTimeout(tick, 500);
    };

    tick();
  });
}

function handleResult(result, preview) {
  setProgress(100);
  const url = `${result.url}?t=${Date.now()}`;
  setPlayer(url);
  setDownload(result.url, result.file);

  if (preview) {
    $("#player").play().catch(() => {});
    setStatus(`试听已生成：${result.file}${result.cached ? "（来自缓存）" : ""}`);
  } else {
    downloadToLocal(result.url, result.file);
    setStatus(`MP3 已生成，浏览器会下载到本地：${result.file}${result.cached ? "（来自缓存）" : ""}`);
  }
}

function getPreviewText() {
  const textarea = $("#text");
  const selected = textarea.value.slice(textarea.selectionStart, textarea.selectionEnd).trim();
  if (selected) return selected;
  return textarea.value
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .slice(0, 8)
    .join("\n")
    .trim();
}

function setPlayer(url) {
  if (activeAudioUrl) URL.revokeObjectURL(activeAudioUrl);
  $("#player").src = url;
  $("#player").load();
}

function setDownload(url, filename) {
  const link = $("#downloadLink");
  link.href = url;
  link.download = filename;
  link.hidden = false;
}

function downloadToLocal(url, filename) {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
}

async function clearCache() {
  setStatus("正在清理缓存 ...");
  await postJson("/api/cache/clear", {});
  setProgress(0);
  setStatus("缓存已清理。");
}

function setBusy(busy) {
  $("#preview").disabled = busy;
  $("#generate").disabled = busy;
}

function setProgress(value) {
  const progress = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
  $("#progress").value = progress;
  $("#progressText").textContent = `${progress}%`;
}

function setStatus(message, isError = false) {
  const status = $("#status");
  status.textContent = message;
  status.style.color = isError ? "#b91c1c" : "#4b5563";
}

function clearPollTimer() {
  if (pollTimer) {
    window.clearTimeout(pollTimer);
    pollTimer = null;
  }
}

async function getJson(url) {
  const response = await fetch(url);
  return parseResponse(response);
}

async function postJson(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return parseResponse(response);
}

async function parseResponse(response) {
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error || "请求失败。");
  return data;
}
