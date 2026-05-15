# TTS Studio

一个基于 Node.js 的文字转语音 MP3 工具，面向英语词表朗读场景。支持单词、拼读、中文释义、例句、翻译、停顿和浏览器下载。

## 功能特性

- 英文与中文分音色朗读。
- 支持单词拼读：单词 -> 字母拼读 -> 单词再读一遍。
- 自动把常见词性缩写读成中文，例如 `n.` 读作“名词”，`adj.` 读作“形容词”。
- 支持短/中/长停顿，并使用真实静音音频合并。
- 生成标准 MP3，支持试听、进度显示和下载到本地。
- 支持缓存，相同内容可更快生成。
- 支持 Render 一键部署配置。

## 技术栈

- Node.js >= 20
- 原生 HTTP Server
- `node-edge-tts`：调用 Microsoft Edge 在线 TTS
- `ffmpeg-static`：生成静音段并合并 MP3

## 本地运行

```powershell
npm install
npm start
```

启动后访问控制台输出的地址，例如：

```text
http://127.0.0.1:3000
```

如果 `3000` 端口被占用，服务会自动尝试 `3001`、`3002` 等后续端口，并在控制台打印最终地址。

健康检查：

```powershell
Invoke-WebRequest -UseBasicParsing http://127.0.0.1:3000/health
```

正常返回：

```json
{"ok":true}
```

## 使用说明

1. 在文本框输入词表内容。
2. 选择模板、停顿、模式、音色和语速。
3. 如需拼读，勾选“拼读单词”。
4. 点击“试听”生成预览音频。
5. 点击“生成并下载 MP3”保存到本地。

示例输入：

```text
cricket /ˈkrɪkɪt/ n. 蟋蟀；板球
例句：The chirp of a cricket broke the silence of the night.
翻译：蟋蟀的鸣叫声打破了夜晚的寂静。
```

## 接口

### `GET /health`

健康检查。

### `GET /api/options`

获取前端选项，包括音色、模板、停顿和模式。

### `POST /api/synthesize`

创建语音生成任务。前端默认使用异步模式：

```json
{
  "async": true,
  "text": "cricket /ˈkrɪkɪt/ n. 蟋蟀",
  "template": "complete",
  "pause": "medium",
  "mode": "balanced",
  "voiceProfile": "英中女声",
  "rate": "-6%",
  "spellWords": true,
  "useCache": true,
  "outputName": "tts_output.mp3"
}
```

返回：

```json
{
  "ok": true,
  "jobId": "xxxx",
  "statusUrl": "/api/jobs/xxxx"
}
```

### `GET /api/jobs/:id`

查询生成进度。

### `GET /audio/:filename`

下载或播放生成后的 MP3。

## 部署到 Render

项目已包含 `render.yaml`。部署步骤：

1. 打开 `https://render.com/deploy?repo=https://github.com/zxwy06/text-to-speech`
2. 登录 Render 并连接 GitHub 仓库。
3. Render 会读取 `render.yaml`。
4. 点击 Deploy。

Render 配置：

- Build command: `npm ci`
- Start command: `npm start`
- Health check path: `/health`
- `NODE_VERSION=20`
- `HOST=0.0.0.0`

部署完成后访问 Render 提供的 `.onrender.com` 地址。

## Docker 部署

```powershell
docker build -t tts-studio-node .
docker run --rm -p 3000:3000 tts-studio-node
```

然后访问：

```text
http://127.0.0.1:3000
```

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | 服务端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `OUTPUT_DIR` | `./output` | MP3 输出目录 |
| `MAX_TEXT_LENGTH` | `8000` | 单次输入最大字符数 |

## 注意事项

- 语音合成依赖 Microsoft Edge 在线 TTS，需要服务器能访问外网。
- Render 免费实例可能会休眠，首次访问可能较慢。
- 生成文件默认保存在服务器本地 `output` 目录；云平台重启后历史文件可能丢失。
- 如果需要长期保存音频，建议接入对象存储或 Render Disk。

## 常见问题

### 端口被占用怎么办？

直接运行 `npm start`。服务会自动尝试后续端口，并在控制台输出最终访问地址。

### 为什么生成比较慢？

中英文分音色、停顿和 MP3 合并都需要逐段处理。页面会显示生成进度。

### 手机播放音质差怎么办？

当前音频质量受 Edge TTS 输出格式和 MP3 合并参数影响。如果需要更高质量，可以把后端输出格式和 ffmpeg 合并码率提升到更高档位。
