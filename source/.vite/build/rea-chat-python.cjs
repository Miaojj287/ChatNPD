"use strict";
// Chat "python" tool (2026-11-12 agent parity). The original ChatGPT agent can
// run Python for exact analysis, tables, charts and generated files. ChatNPD
// runs code locally with /usr/bin/python3 inside a macOS sandbox profile: no
// network, writes only to this chat's work directory, home directory hidden.
// Files saved to ./outputs/ are returned as reply files.
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { spawn, execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");

const TIMEOUT_MS = 60000, MAX_CAPTURE = 256 * 1024, MAX_TEXT = 20000, MAX_CODE = 100000;
const MAX_OUTPUT_FILES = 8, MAX_OUTPUT_FILE_BYTES = 8 * 1024 * 1024, MAX_OUTPUT_TOTAL = 12 * 1024 * 1024;
const PYTHON = "/usr/bin/python3", SANDBOX = "/usr/bin/sandbox-exec";
const DEFINITION = { name: "python", label: "运行 Python",
  description: "在本机隔离沙箱中运行Python 3代码，用于精确计算、数据分析、处理CSV/Excel/JSON、绘制图表或生成Word/Excel/图片等文件（可用本机已装的numpy、matplotlib、openpyxl、python-docx等；缺少的库不要安装，改用标准库）。无网络。工作目录是当前聊天专用目录，跨回合保留变量以外的文件；用户在本聊天上传的附件副本位于 ./inputs/。把要交给用户的文件保存到 ./outputs/（每次最多8个）；结果会返回每个文件的绝对路径，回答时用 Markdown 嵌入：图片、视频（mp4/webm，可用 matplotlib.animation 配合本机 ffmpeg 生成）和音频（wav/mp3等）用 ![说明](路径) 直接显示播放，其它文件用 [文件名](路径) 显示为文件链接。不要贴 base64。60秒超时；用print输出需要的结果，返回stdout/stderr（最多20000字）。",
  parameters: { type: "object", properties: { code: { type: "string", description: "完整的Python 3代码；每次独立运行，需要的数据请从文件读取或在代码中重新计算" } }, required: ["code"], additionalProperties: false } };

const fail = (code, message) => Object.assign(new Error(message), { code });
const safeName = value => String(value ?? "").replace(/[\x00-\x1f\x7f/\\:]/g, "_").replace(/^\.+/, "_").slice(0, 180) || "file";
const quote = value => '"' + String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
const MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
  ".csv": "text/csv", ".txt": "text/plain", ".md": "text/markdown", ".json": "application/json", ".html": "text/html", ".pdf": "application/pdf",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation", ".zip": "application/zip" };

let userSite;
function pythonUserSite() {
  if (userSite !== undefined) return userSite;
  try { userSite = execFileSync(PYTHON, ["-m", "site", "--user-site"], { encoding: "utf8", timeout: 10000, env: { PATH: "/usr/bin:/bin", HOME: os.homedir() } }).trim() || null; }
  catch { userSite = null; }
  return userSite;
}
function sandboxProfile(work, tmp, site) {
  const home = os.homedir();
  return ["(version 1)", "(allow default)", "(deny network*)", "(deny file-write*)",
    `(allow file-write* (subpath ${quote(work)}) (subpath ${quote(tmp)}) (literal "/dev/null") (literal "/dev/dtracehelper") (literal "/dev/tty"))`,
    `(deny file-read* (subpath ${quote(home)}))`,
    `(allow file-read* (literal ${quote(home)}) (subpath ${quote(work)}) (subpath ${quote(tmp)})${site ? ` (subpath ${quote(path.dirname(path.dirname(path.dirname(site))))})` : ""})`].join("\n");
}
function listFiles(directory) {
  const out = new Map();
  try { for (const entry of fs.readdirSync(directory, { withFileTypes: true })) if (entry.isFile()) { const stat = fs.statSync(path.join(directory, entry.name)); out.set(entry.name, `${stat.size}:${stat.mtimeMs}`); } } catch {}
  return out;
}
function tail(text) { return text.length > MAX_TEXT ? `[前 ${text.length - MAX_TEXT} 字已省略]\n` + text.slice(-MAX_TEXT) : text; }

function createChatPython({ home, threadFiles = () => [], fileDirectory = path.join(home, "rea-chat-files-v1") } = {}) {
  if (!home) throw Error("Python 工作目录不可用");
  function workFor(threadId) {
    const id = typeof threadId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(threadId) ? threadId : "shared";
    const work = path.join(home, "rea-chat-python-v1", id);
    for (const sub of ["", "inputs", "outputs", ".run", ".tmp"]) fs.mkdirSync(path.join(work, sub), { recursive: true, mode: 0o700 });
    return fs.realpathSync(work); // sandbox rules match resolved paths
  }
  function stageInputs(work, threadId) {
    const staged = [];
    for (const file of (threadFiles(threadId) ?? []).slice(0, 32)) {
      try {
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(file?.id ?? "")) continue;
        const source = path.join(fileDirectory, `${file.id}.original`), target = path.join(work, "inputs", safeName(file.name));
        const stat = fs.lstatSync(source); if (!stat.isFile() || stat.isSymbolicLink()) continue;
        const existing = fs.lstatSync(target, { throwIfNoEntry: false });
        if (!existing || existing.size !== stat.size) fs.copyFileSync(source, target);
        staged.push(path.basename(target));
      } catch { /* Unavailable attachments are skipped; the model still has their extracted text. */ }
    }
    return staged;
  }
  async function execute(args, { signal, threadId } = {}) {
    const code = typeof args?.code === "string" ? args.code : null;
    if (!code || !code.trim() || code.length > MAX_CODE) throw fail("INVALID_ARGUMENTS", "code 须为非空 Python 代码（最多100000字）");
    if (!fs.existsSync(PYTHON) || !fs.existsSync(SANDBOX)) throw fail("PYTHON_UNAVAILABLE", "本机没有可用的 Python 3 或系统沙箱");
    const work = workFor(threadId), tmp = path.join(work, ".tmp"), inputs = stageInputs(work, threadId), site = pythonUserSite();
    const outputs = path.join(work, "outputs"), before = listFiles(outputs);
    const script = path.join(work, ".run", `cell-${Date.now()}.py`); fs.writeFileSync(script, code, { mode: 0o600 });
    const started = Date.now();
    const { stdout, stderr, exitCode, timedOut } = await new Promise((resolve, reject) => {
      const child = spawn(SANDBOX, ["-p", sandboxProfile(work, tmp, site), PYTHON, "-B", script], { cwd: work, stdio: ["ignore", "pipe", "pipe"],
        env: { PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin", HOME: work, TMPDIR: tmp, LANG: "en_US.UTF-8", PYTHONIOENCODING: "utf-8", MPLBACKEND: "Agg",
          MPLCONFIGDIR: path.join(tmp, "mpl"), ...(site ? { PYTHONPATH: site } : {}) } });
      let out = "", err = "", timedOut = false;
      const take = (current, chunk) => current.length >= MAX_CAPTURE ? current : current + chunk.toString("utf8").slice(0, MAX_CAPTURE - current.length);
      child.stdout.on("data", chunk => { out = take(out, chunk); }); child.stderr.on("data", chunk => { err = take(err, chunk); });
      const kill = () => { try { child.kill("SIGKILL"); } catch {} };
      const timer = setTimeout(() => { timedOut = true; kill(); }, TIMEOUT_MS);
      const onAbort = () => kill(); signal?.addEventListener?.("abort", onAbort, { once: true });
      child.on("error", error => { clearTimeout(timer); reject(fail("PYTHON_START", "Python 无法启动：" + error.message)); });
      child.on("close", code => { clearTimeout(timer); signal?.removeEventListener?.("abort", onAbort); resolve({ stdout: out, stderr: err, exitCode: code, timedOut }); });
    });
    if (signal?.aborted) throw signal.reason ?? fail("ABORTED", "已停止");
    const after = listFiles(outputs), changed = [...after].filter(([name, sig]) => before.get(name) !== sig).map(([name]) => name);
    const content = [], files = [], warnings = []; let total = 0;
    // Immutable per-run copies: later runs that rewrite outputs/<name> must not
    // change files an earlier reply already embeds by path.
    const published = path.join(work, "published", String(started)); let publishedReady = false;
    for (const name of changed.slice(0, MAX_OUTPUT_FILES)) {
      const full = path.join(outputs, name), stat = fs.lstatSync(full);
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
      if (stat.size > MAX_OUTPUT_FILE_BYTES || total + stat.size > MAX_OUTPUT_TOTAL) { warnings.push(`${name} 超过回复文件大小上限，未附上`); continue; }
      const bytes = fs.readFileSync(full); total += bytes.length;
      const mimeType = MIME[path.extname(name).toLowerCase()] ?? "application/octet-stream";
      let publishedPath = null;
      try { if (!publishedReady) { fs.mkdirSync(published, { recursive: true, mode: 0o700 }); publishedReady = true; }
        publishedPath = path.join(published, name); try { fs.linkSync(full, publishedPath); } catch { fs.copyFileSync(full, publishedPath); } }
      catch { publishedPath = null; }
      files.push({ name, bytes: bytes.length, mimeType, sha256: createHash("sha256").update(bytes).digest("hex"), ...(publishedPath ? { path: publishedPath } : {}) });
      // Reply-file storage skips image/* resources (those are MCP inline images), so
      // charts are attached as ordinary downloadable files under their own name.
      content.push({ type: "resource", resource: { uri: `file:///outputs/${encodeURIComponent(name)}`, name, mimeType: mimeType.startsWith("image/") ? "application/octet-stream" : mimeType, blob: bytes.toString("base64") } });
    }
    if (changed.length > MAX_OUTPUT_FILES) warnings.push(`本次新增 ${changed.length} 个文件，只附上前 ${MAX_OUTPUT_FILES} 个`);
    const ok = exitCode === 0 && !timedOut;
    return { ok: true, status: "complete", connection: "ChatNPD", tool: "python", exitCode, timedOut, elapsedMs: Date.now() - started,
      stdout: tail(stdout), stderr: tail(stderr.replace(/^python3: error: couldn't create cache file .*xcrun_db.*\n?/gm, "")), inputs, outputFiles: files, warnings,
      ...(ok ? {} : { executionError: timedOut ? "运行超过60秒被停止" : `Python 以退出码 ${exitCode} 结束，请根据stderr修正代码` }),
      result: { isError: false, content: [{ type: "text", text: tail(stdout) }, ...content] } };
  }
  return { definition: DEFINITION, execute };
}
// Model-facing and saved-observation copy without file bytes.
function modelResultOf(result) {
  if (!result || typeof result !== "object") return result;
  const { result: _raw, ...rest } = result;
  return rest.outputFiles?.length ? { ...rest, outputFilesNote: "在回答中合适的位置用 Markdown 展示这些文件（与原版桌面应用一致）：图片、mp4/webm 视频和音频写 ![简短说明](path)，会直接显示或播放；其它文件写 [文件名或“下载 xxx”](path)，会显示为可点击打开的文件链接。path 用上面 outputFiles 里的绝对路径原样写（含空格也照写）。没有在正文里引用的文件会自动列在回答末尾。不要粘贴文件内容或 base64。" } : rest;
}

module.exports = { createChatPython, modelResultOf, DEFINITION, sandboxProfile };
