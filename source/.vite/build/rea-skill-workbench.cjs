"use strict";
const fs = require("node:fs"), path = require("node:path"), { createHash, randomUUID } = require("node:crypto");
const hash = value => createHash("sha256").update(value).digest("hex");
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const fail = (code, message) => Object.assign(Error(message), { code });
const CATEGORY_DEFINITIONS = Object.freeze([
  { id: "writing", name: "写作与内容", aliases: ["writing", "content", "写作", "内容", "翻译"] },
  { id: "documents", name: "文档与表格", aliases: ["documents", "spreadsheet", "presentation", "文档", "表格", "演示", "模板"] },
  { id: "research", name: "投研与数据", aliases: ["research", "finance", "data", "投研", "金融", "财经", "数据"] },
  { id: "development", name: "设计与开发", aliases: ["design", "development", "engineering", "设计", "开发", "编程", "可视化"] },
  { id: "office", name: "办公协作", aliases: ["office", "collaboration", "productivity", "办公", "协作", "飞书", "会议"] },
  { id: "career", name: "求职与职业", aliases: ["career", "resume", "求职", "职业", "简历", "招聘"] },
  { id: "general", name: "通用工具", aliases: ["general", "tools", "通用", "工具", "其它", "其他"] },
]);
const categoryById = new Map(CATEGORY_DEFINITIONS.map(category => [category.id, category]));
function scalar(value) {
  const text = String(value ?? "").trim();
  if (text.startsWith('"')) try { return JSON.parse(text); } catch { return text.replace(/^"|"$/g, ""); }
  return text.replace(/^'|'$/g, "").replace(/''/g, "'");
}
function metadata(markdown) {
  const header = /^---\s*\r?\n([\s\S]*?)\r?\n---(?:\s*\r?\n|$)/.exec(markdown)?.[1] ?? "";
  const lines = header.split(/\r?\n/), output = {};
  for (let index = 0; index < lines.length; index++) {
    const match = /^\s*(name|description|category|skill_category|display_name|displayName|short_description|group):\s*(.*)$/.exec(lines[index]);
    if (!match) continue;
    let value = match[2];
    if (/^[>|][+-]?\s*$/.test(value)) {
      const parts = []; while (index + 1 < lines.length && /^\s+\S/.test(lines[index + 1])) parts.push(lines[++index].trim());
      value = parts.join(" ");
    }
    output[match[1]] = scalar(value);
  }
  return output;
}
function categoryFor(skill) {
  const explicit = `${skill.metadata.category ?? skill.metadata.skill_category ?? skill.metadata.group ?? skill.catalogGroup ?? ""}`.toLowerCase();
  const found = CATEGORY_DEFINITIONS.find(category => category.aliases.some(alias => explicit === alias || explicit.includes(alias)));
  if (found && found.id !== "general") return found.id;
  const text = `${skill.name} ${skill.description}`.toLowerCase();
  if (/\b(?:asu|resume|career|interview|recruit|job|offer)\b|求职|简历|秋招|招聘|酥化/.test(text)) return "career";
  if (/feishu|lark|slack|notion|dingtalk|wecom|微信|钉钉|飞书|办公|日历|会议|\bokr\b/.test(text)) return "office";
  if (/spreadsheet|excel|powerpoint|presentation|docx|\bpdf\b|文档|表格|演示|幻灯片/.test(text)) return "documents";
  if (/invest|stock|finance|financial|economic|研报|纪要|财经|股票|回测|投研|宏观|行情/.test(text)) return "research";
  if (/design|develop|code|coding|swift|javascript|react|html|css|svg|animation|gsap|engineering|reverse.engineer|软件|开发|编程|可视化|动画|架构|设计/.test(text)) return "development";
  if (/writing|rewrite|translation|translate|blog|文章|写作|内容创作|翻译|润色/.test(text)) return "writing";
  return found?.id ?? "general";
}

function createSkillsWorkbench({ home, bundleRoot = path.resolve(__dirname, "../../rea-capabilities") } = {}) {
  if (typeof home !== "string" || !path.isAbsolute(home)) throw fail("SKILLS_HOME", "本应用技能目录无效");
  const skillRoot = path.join(home, "skills"), statePath = path.join(home, "skill-workbench.json");
  const warnings = [];
  function readState() {
    try {
      const stat = fs.lstatSync(statePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) throw Error();
      const value = JSON.parse(fs.readFileSync(statePath, "utf8"));
      if (!record(value) || value.version !== 1 || !record(value.categories) || !record(value.materialized)) throw Error();
      return value;
    } catch (error) { if (error.code === "ENOENT") return { version: 1, categories: {}, materialized: {} }; throw fail("SKILLS_STATE", "技能分类记录无法读取，原文件保留"); }
  }
  function writeState(update) {
    const current = readState(), next = update(current), bytes = JSON.stringify(next, null, 2);
    if (Buffer.byteLength(bytes) > 1024 * 1024) throw fail("SKILLS_STATE", "技能分类记录过大");
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    const stage = path.join(home, `.skill-workbench-${randomUUID()}`);
    try { fs.writeFileSync(stage, bytes, { flag: "wx", mode: 0o600 }); fs.renameSync(stage, statePath); }
    finally { try { fs.unlinkSync(stage); } catch {} }
  }
  function directories(directory) {
    try { return fs.readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isDirectory() || entry.isSymbolicLink()).map(entry => entry.name).sort((a, b) => a.localeCompare(b, "en", { numeric: true })); }
    catch { return []; }
  }
  function skillFile(directory) {
    for (const name of ["SKILL.md", "Skill.md", "skill.md"]) try {
      const file = path.join(directory, name), stat = fs.statSync(file);
      if (stat.isFile() && stat.size <= 1024 * 1024) { fs.accessSync(file, fs.constants.R_OK); return file; }
    } catch {}
    return null;
  }
  function readFile(file) {
    const stat = fs.statSync(file); if (!stat.isFile() || stat.size > 1024 * 1024) throw fail("SKILLS_READ", "技能说明过大或不可读");
    return fs.readFileSync(file, "utf8");
  }
  function scanRoots(directory, logicalRoot, origin, rank, output, depth = 0, seen = new Set()) {
    if (depth > 5 || output.length >= 2000) return;
    let canonical; try { canonical = fs.realpathSync(directory); } catch { return; }
    if (seen.has(canonical)) return; seen.add(canonical);
    const file = skillFile(directory);
    if (file) { output.push({ logicalRoot, origin, rank, directory, file, canonical: fs.realpathSync(file) }); return; }
    for (const name of directories(directory)) if ((!name.startsWith(".") || name === ".system") && !["node_modules", "scripts", "assets", "references", "templates"].includes(name)) scanRoots(path.join(directory, name), `${logicalRoot}/${name}`, origin, rank, output, depth + 1, seen);
  }
  function inventory() {
    warnings.length = 0;
    const state = readState(), roots = [];
    scanRoots(skillRoot, "home", "local", 3, roots);
    const cache = path.join(home, "plugins/cache");
    for (const origin of directories(cache)) for (const pack of directories(path.join(cache, origin))) {
      const base = path.join(cache, origin, pack);
      for (const version of directories(base).reverse()) {
        const packRows = []; scanRoots(path.join(base, version, "skills"), `pack:${origin}:${pack}`, "pack", 2, packRows);
        // A skill pack is flattened; only its latest readable resource version
        // is shown. It does not become an external CLI/MCP plugin here.
        if (packRows.length) { roots.push(...packRows); break; }
      }
    }
    let catalog = { skills: [] };
    try { const parsed = JSON.parse(fs.readFileSync(path.join(bundleRoot, "catalog.json"), "utf8")); if (Array.isArray(parsed.skills)) catalog = parsed; } catch { warnings.push("随包技能目录暂时不可读取"); }
    for (const skill of catalog.skills) {
      const directory = path.join(bundleRoot, "skills", skill.id), file = skillFile(directory);
      if (file) roots.push({ logicalRoot: `bundle:${skill.id}`, origin: "bundle", rank: 1, directory, file, canonical: fs.realpathSync(file), catalog: skill });
    }
    const known = new Map(), materializedPaths = new Set(roots.map(source => state.materialized[`skill-${hash(source.logicalRoot).slice(0, 24)}`]).filter(value => typeof value === "string"));
    for (const source of roots.sort((a, b) => b.rank - a.rank)) {
      try {
        const id = `skill-${hash(source.logicalRoot).slice(0, 24)}`;
        const mapped = state.materialized[id], expectedMapped = path.join(skillRoot, `workbench-${id.slice(6)}`, "SKILL.md");
        const effectiveFile = mapped === expectedMapped && skillFile(path.dirname(mapped)) === mapped ? mapped : source.file;
        if (source.origin === "local" && materializedPaths.has(source.file)) continue;
        const markdown = readFile(effectiveFile), meta = metadata(markdown), name = meta.name || source.catalog?.name || path.basename(source.directory);
        const description = meta.description || source.catalog?.description || "";
        const key = `${name.toLowerCase()}:${hash(markdown)}`;
        if (known.has(key)) continue;
        let displayName = meta.display_name || meta.displayName || name, icon = null;
        try {
          const hints = fs.readFileSync(path.join(path.dirname(effectiveFile), "agents/openai.yaml"), "utf8");
          displayName = scalar(/^\s*display_name:\s*(.*)$/m.exec(hints)?.[1] ?? displayName);
          const asset = scalar(/^\s*icon_small:\s*(.*)$/m.exec(hints)?.[1] ?? "");
          if (asset && !path.isAbsolute(asset) && !asset.split(/[\\/]/).includes("..") && fs.existsSync(path.join(path.dirname(effectiveFile), asset))) icon = path.join(path.dirname(effectiveFile), asset);
        } catch {}
        const item = { id, name, displayName, description, path: effectiveFile, sourcePath: source.file, sourceRoot: source.directory,
          readable: true, revision: hash(markdown), pathAliases: [...new Set([source.file, source.canonical, effectiveFile, fs.realpathSync(effectiveFile)])], metadata: meta, catalogGroup: source.catalog?.group, dependency: source.catalog?.dependency ?? null,
          serviceDependent: source.catalog?.serviceDependent === true, origin: source.origin, materialized: effectiveFile !== source.file,
          interface: icon ? { iconSmall: icon } : null };
        item.category = categoryById.has(state.categories[id]) ? state.categories[id] : categoryFor(item);
        item.categoryName = categoryById.get(item.category).name;
        known.set(key, item);
      } catch { warnings.push("一个技能说明暂时不可读取，其原文件已保留"); }
    }
    return [...known.values()].sort((a, b) => a.displayName.localeCompare(b.displayName, "zh-CN", { numeric: true }));
  }
  function locate(id) {
    if (typeof id !== "string" || !/^skill-[a-f0-9]{24}$/.test(id)) throw fail("SKILLS_ID", "技能标识无效");
    const skill = inventory().find(skill => skill.id === id); if (!skill) throw fail("SKILLS_MISSING", "技能说明已移动或无法读取，请刷新目录"); return skill;
  }
  function list() {
    const skills = inventory().map(({ metadata, sourceRoot, catalogGroup, ...skill }) => skill);
    const categories = CATEGORY_DEFINITIONS.map(({ id, name }) => ({ id, name, count: skills.filter(skill => skill.category === id).length }));
    return { skills, categories, warnings: [...new Set(warnings)], classification: "stable-metadata-and-rules" };
  }
  function read({ id }) {
    const skill = locate(id), markdown = readFile(skill.path);
    return { ...skill, markdown, files: fs.readdirSync(path.dirname(skill.path), { withFileTypes: true }).filter(item => !item.name.startsWith(".")).slice(0, 200).map(item => ({ name: item.name, kind: item.isDirectory() ? "directory" : "file" })) };
  }
  function setCategory({ id, category }) {
    locate(id); if (!categoryById.has(category)) throw fail("SKILLS_CATEGORY", "技能分类不存在");
    writeState(state => ({ ...state, categories: { ...state.categories, [id]: category } }));
    return { id, category };
  }
  function prepareToggle({ id, enabled }) {
    if (typeof enabled !== "boolean") throw fail("SKILLS_ENABLED", "技能启用值无效");
    const skill = locate(id);
    if (skill.origin === "local" && path.basename(skill.path) === "SKILL.md" || skill.materialized || !enabled) return { id, path: skill.path, name: skill.name, enabled, materialized: skill.materialized, needsReload: false };
    fs.mkdirSync(skillRoot, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(skillRoot).isSymbolicLink()) throw fail("SKILLS_HOME", "本应用技能根目录为链接，未写入新资源");
    const destination = path.join(skillRoot, `workbench-${id.slice(6)}`), stage = path.join(skillRoot, `.workbench-${randomUUID()}`);
    if (fs.existsSync(destination)) throw fail("SKILLS_EXISTS", "同名技能资源已存在，保留内容并等待刷新");
    fs.mkdirSync(stage, { mode: 0o700 }); let bytes = 0, files = 0;
    const canonicalRoot = fs.realpathSync(path.dirname(skill.path));
    function copy(source, target, ancestry = new Set()) {
      const canonical = fs.realpathSync(source), relative = path.relative(canonicalRoot, canonical);
      if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw fail("SKILLS_RESOURCE", "技能包含目录外的链接资源，原文件保留");
      if (ancestry.has(canonical)) throw fail("SKILLS_RESOURCE", "技能资源包含循环链接，原文件保留");
      const stat = fs.statSync(source);
      if (stat.isDirectory()) {
        fs.mkdirSync(target, { recursive: true, mode: 0o700 }); const next = new Set(ancestry).add(canonical);
        for (const name of fs.readdirSync(source)) if (name !== ".git") copy(path.join(source, name), path.join(target, name), next);
      } else if (stat.isFile()) {
        bytes += stat.size; if (++files > 20000 || bytes > 256 * 1024 * 1024) throw fail("SKILLS_RESOURCE", "技能资源超过本次本地复制范围，原文件保留");
        fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL); fs.chmodSync(target, stat.mode & 0o100 ? 0o700 : 0o600);
      } else throw fail("SKILLS_RESOURCE", "技能资源不是普通文件，原文件保留");
    }
    try {
      copy(path.dirname(skill.path), stage);
      const entry = path.join(stage, path.basename(skill.path));
      if (path.basename(skill.path) !== "SKILL.md") fs.renameSync(entry, path.join(stage, "SKILL.md"));
      if (fs.existsSync(destination)) throw fail("SKILLS_EXISTS", "同名技能资源已出现，原内容保留");
      fs.renameSync(stage, destination);
      const effectivePath = path.join(destination, "SKILL.md");
      writeState(state => ({ ...state, materialized: { ...state.materialized, [id]: effectivePath } }));
      return { id, path: effectivePath, name: skill.name, enabled, materialized: true, needsReload: true, fileCount: files };
    } finally { if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true }); }
  }
  return { list, read, setCategory, prepareToggle };
}

function installSkillsWorkbench({ ipcMain, home, trusted, bundleRoot }) {
  const workbench = createSkillsWorkbench({ home, bundleRoot });
  const methods = { list: () => workbench.list(), read: input => workbench.read(input), "set-category": input => workbench.setCategory(input), "prepare-toggle": input => workbench.prepareToggle(input) };
  for (const [method, run] of Object.entries(methods)) ipcMain.handle(`rea:skills-workbench:${method}`, (event, input = {}) => {
    trusted(event); if (!record(input) || input.hostId != null && input.hostId !== "local") throw fail("SKILLS_HOST", "当前工作台管理本机技能");
    return run(input);
  });
  return workbench;
}
module.exports = { createSkillsWorkbench, installSkillsWorkbench, CATEGORY_DEFINITIONS };
