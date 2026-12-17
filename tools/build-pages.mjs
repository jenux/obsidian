#!/usr/bin/env node
/**
 * 把 Obsidian 的 public/ 目录构建成可直接部署到 GitHub Pages 的静态站点。
 *
 * 用法：node tools/build-pages.mjs [输出目录，默认 dist]
 * 零依赖：Markdown 渲染器内置于本文件，不依赖 npm install。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(ROOT, "public");
const OUT = path.resolve(ROOT, process.argv[2] || "dist");

const SITE_TITLE = "Jenux 的笔记";
const SITE_DESC = "Obsidian 公开笔记";

/* ------------------------------------------------------------------ */
/* 工具函数                                                            */
/* ------------------------------------------------------------------ */

const escapeHtml = (s) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const escapeAttr = escapeHtml;

function walk(dir, exts) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, exts));
    else if (exts.includes(path.extname(entry.name).toLowerCase())) out.push(full);
  }
  return out;
}

/** 文件名 -> URL 安全的 slug（保留中文，空格转连字符） */
function slugify(name) {
  return name
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/[^\p{L}\p{N}-]+/gu, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function parseFrontmatter(raw) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { data: {}, body: raw };
  const data = {};
  let currentKey = null;
  for (const line of m[1].split(/\r?\n/)) {
    const item = line.match(/^\s*-\s+(.*)$/);
    if (item && currentKey) {
      if (!Array.isArray(data[currentKey])) data[currentKey] = [];
      data[currentKey].push(item[1].trim().replace(/^["']|["']$/g, ""));
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    currentKey = kv[1];
    let v = kv[2].trim();
    if (v === "") data[currentKey] = [];
    else if (v.startsWith("[") && v.endsWith("]")) {
      data[currentKey] = v
        .slice(1, -1)
        .split(",")
        .map((s) => s.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean);
    } else data[currentKey] = v.replace(/^["']|["']$/g, "");
  }
  return { data, body: raw.slice(m[0].length) };
}

/* ------------------------------------------------------------------ */
/* Markdown 渲染（零依赖，覆盖笔记常用语法）                            */
/* ------------------------------------------------------------------ */

function renderInline(text, ctx) {
  let s = text;
  // 行内代码先占位，避免内部被后续规则处理
  const codes = [];
  s = s.replace(/`([^`]+)`/g, (_, c) => {
    codes.push(c);
    return `\u0000CODE${codes.length - 1}\u0000`;
  });

  // 图片 ![alt](url)
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, (_, alt, src, title) => {
    const resolved = ctx.resolveAsset ? ctx.resolveAsset(src) : null;
    if (resolved) src = resolved;
    return `<img src="${escapeAttr(src)}" alt="${escapeAttr(alt)}"${title ? ` title="${escapeAttr(title)}"` : ""} loading="lazy">`;
  });

  // 链接 [text](url)
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, (_, label, href, title) => {
    const external = /^https?:\/\//i.test(href);
    const attrs = external ? ' target="_blank" rel="noopener noreferrer"' : "";
    return `<a href="${escapeAttr(href)}"${title ? ` title="${escapeAttr(title)}"` : ""}${attrs}>${label}</a>`;
  });

  // Obsidian 双链 [[note|alias]]
  s = s.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, alias) => {
    const label = alias || target;
    const resolved = ctx.resolveNote ? ctx.resolveNote(target) : null;
    if (resolved) return `<a href="${escapeAttr(resolved)}">${label}</a>`;
    return `<span class="wikilink-missing">${label}</span>`;
  });

  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  s = s.replace(/(^|[^\w])_([^_\n]+)_/g, "$1<em>$2</em>");
  s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  s = s.replace(/==([^=]+)==/g, "<mark>$1</mark>");

  // 行尾硬换行
  s = s.replace(/ {2,}\n/g, "<br>\n");

  s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => `<code>${escapeHtml(codes[Number(i)])}</code>`);
  return s;
}

function renderMarkdown(raw, ctx) {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let i = 0;

  const isTableSep = (l) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(l);

  while (i < lines.length) {
    const line = lines[i];

    // 代码块
    const fence = line.match(/^\s*(```|~~~)\s*([\w+-]*)\s*$/);
    if (fence) {
      const lang = fence[2] || "";
      const buf = [];
      i++;
      while (i < lines.length && !new RegExp(`^\\s*${fence[1]}`).test(lines[i])) buf.push(lines[i++]);
      i++;
      out.push(
        `<pre class="code-block"${lang ? ` data-lang="${escapeAttr(lang)}"` : ""}><code>${escapeHtml(buf.join("\n"))}</code></pre>`
      );
      continue;
    }

    // 空行
    if (!line.trim()) {
      i++;
      continue;
    }

    // 分隔线
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push("<hr>");
      i++;
      continue;
    }

    // 标题
    const h = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) {
      const level = h[1].length;
      const id = ctx.headingIds ? ctx.headingIds(h[2]) : "";
      out.push(`<h${level}${id ? ` id="${escapeAttr(id)}"` : ""}>${renderInline(h[2], ctx)}</h${level}>`);
      i++;
      continue;
    }

    // 表格
    if (line.includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const split = (l) =>
        l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
      const head = split(line);
      const aligns = split(lines[i + 1]).map((c) => {
        if (/^:-+:$/.test(c)) return "center";
        if (/^-+:$/.test(c)) return "right";
        return "";
      });
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(split(lines[i++]));
      }
      const th = head.map((c, k) => `<th${aligns[k] ? ` style="text-align:${aligns[k]}"` : ""}>${renderInline(c, ctx)}</th>`).join("");
      const tr = rows
        .map((r) => `<tr>${head.map((_, k) => `<td${aligns[k] ? ` style="text-align:${aligns[k]}"` : ""}>${renderInline(r[k] ?? "", ctx)}</td>`).join("")}</tr>`)
        .join("");
      out.push(`<div class="table-wrap"><table><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table></div>`);
      continue;
    }

    // 引用
    if (/^\s*>/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ""));
      out.push(`<blockquote>${renderMarkdown(buf.join("\n"), ctx)}</blockquote>`);
      continue;
    }

    // 列表（有序 / 无序，支持一层嵌套与任务列表）
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        const m = lines[i].match(/^\s*([-*+]|\d+[.)])\s+(.*)$/);
        let content = m[2];
        i++;
        // 续行（缩进且不是新列表项）
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
          content += "\n" + lines[i].trim();
          i++;
        }
        const task = content.match(/^\[([ xX])\]\s+(.*)$/s);
        if (task) {
          const checked = task[1].toLowerCase() === "x";
          items.push(
            `<li class="task-item"><input type="checkbox" disabled${checked ? " checked" : ""}> ${renderInline(task[2], ctx)}</li>`
          );
        } else {
          items.push(`<li>${renderInline(content, ctx)}</li>`);
        }
      }
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}>${items.join("")}</${tag}>`);
      continue;
    }

    // 段落
    const buf = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*(```|~~~|>|#{1,6}\s|([-*+]|\d+[.)])\s)/.test(lines[i]) &&
      !/^\s*([-*_])(\s*\1){2,}\s*$/.test(lines[i])
    ) {
      buf.push(lines[i++]);
    }
    out.push(`<p>${renderInline(buf.join("\n"), ctx)}</p>`);
  }
  return out.join("\n");
}

/* ------------------------------------------------------------------ */
/* 读取与处理文档                                                       */
/* ------------------------------------------------------------------ */

const mdFiles = walk(SRC, [".md"]);
const assetFiles = walk(SRC, [".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".avif", ".pdf"]);

/** 建立 wiki 链接解析表：文件名 / 相对路径 -> 页面地址 */
const noteIndex = new Map();
const usedSlugs = new Set();
const docs = [];

for (const file of mdFiles) {
  const rel = path.relative(SRC, file).split(path.sep).join("/");
  const raw = fs.readFileSync(file, "utf8");
  const { data, body } = parseFrontmatter(raw);
  const baseName = path.basename(file, ".md");
  const dir = path.dirname(rel) === "." ? "" : path.dirname(rel);
  const baseSlug = slugify(baseName) || "note";
  let slug = baseSlug;
  let n = 2;
  while (usedSlugs.has(slug)) slug = `${baseSlug}-${n++}`;
  usedSlugs.add(slug);

  const tags = []
    .concat(data.tags || [], data.tag || [])
    .flatMap((t) => String(t).split(/[,\s]+/))
    .map((t) => t.replace(/^#/, "").trim())
    .filter(Boolean);

  const title = (typeof data.title === "string" && data.title) || baseName;
  docs.push({
    file,
    rel,
    dir,
    slug,
    url: `${slug}.html`,
    title,
    tags: [...new Set(tags)],
    date: data.date ? String(data.date) : "",
    body,
  });
}

for (const d of docs) {
  noteIndex.set(d.slug, d.url);
  noteIndex.set(d.title.toLowerCase(), d.url);
  noteIndex.set(path.basename(d.rel, ".md").toLowerCase(), d.url);
  noteIndex.set(d.rel.replace(/\.md$/, "").toLowerCase(), d.url);
}

/** 资源文件复制映射：相对路径 -> dist 内路径 */
const assetMap = new Map();
for (const file of assetFiles) {
  const rel = path.relative(SRC, file).split(path.sep).join("/");
  const distRel = `assets/${rel}`;
  assetMap.set(rel, distRel);
  assetMap.set(path.basename(rel), distRel);
}

function makeCtx(doc) {
  let hCount = 0;
  const seen = new Map();
  return {
    headingIds: (text) => {
      const base = slugify(text.replace(/[`*_~]/g, "")) || `section-${++hCount}`;
      const count = seen.get(base) || 0;
      seen.set(base, count + 1);
      return count ? `${base}-${count}` : base;
    },
    resolveNote: (target) => {
      const clean = target.trim().replace(/\.md$/i, "");
      const candidates = [clean.toLowerCase(), path.basename(clean).toLowerCase(), clean.split("#")[0].toLowerCase()];
      for (const c of candidates) if (noteIndex.has(c)) return noteIndex.get(c);
      return null;
    },
    resolveAsset: (src) => {
      if (/^(https?:)?\/\//i.test(src) || src.startsWith("data:")) return null;
      const clean = src.replace(/^\.\//, "");
      if (assetMap.has(clean)) return assetMap.get(clean);
      if (assetMap.has(path.basename(clean))) return assetMap.get(path.basename(clean));
      // 相对当前文档目录
      const rel = path.posix.normalize(path.posix.join(path.posix.dirname(doc.rel), clean));
      return assetMap.get(rel) || null;
    },
  };
}

/* ------------------------------------------------------------------ */
/* 页面模板                                                            */
/* ------------------------------------------------------------------ */

const css = `
:root{
  --bg:#f7f7f5; --panel:#ffffff; --text:#1f2328; --muted:#656d76;
  --border:#e4e6ea; --accent:#2563eb; --accent-soft:#eff4ff; --code-bg:#f3f4f6;
  --radius:14px;
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{
  margin:0;background:var(--bg);color:var(--text);
  font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
  line-height:1.75;font-size:16px;
}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
.wrap{max-width:860px;margin:0 auto;padding:0 20px}
header.site{border-bottom:1px solid var(--border);background:rgba(255,255,255,.85);backdrop-filter:blur(8px);position:sticky;top:0;z-index:10}
header.site .wrap{display:flex;align-items:center;justify-content:space-between;height:60px;gap:16px}
.brand{font-weight:700;font-size:17px;color:var(--text);letter-spacing:.2px}
.brand:hover{text-decoration:none;color:var(--accent)}
header.site nav a{color:var(--muted);font-size:14px;margin-left:16px}
header.site nav a:hover{color:var(--text)}
main{padding:34px 0 60px}
.hero{padding:10px 0 24px}
.hero h1{font-size:30px;margin:0 0 8px;letter-spacing:-.4px}
.hero p{margin:0;color:var(--muted)}
.filters{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 20px}
.chip{border:1px solid var(--border);background:var(--panel);color:var(--muted);border-radius:999px;padding:4px 12px;font-size:13px;cursor:pointer;transition:all .15s}
.chip:hover{border-color:var(--accent);color:var(--accent)}
.chip.active{background:var(--accent-soft);border-color:var(--accent);color:var(--accent);font-weight:600}
.cards{display:grid;gap:14px}
.card{display:block;background:var(--panel);border:1px solid var(--border);border-radius:var(--radius);padding:18px 20px;color:inherit;transition:box-shadow .15s,border-color .15s,transform .15s}
.card:hover{text-decoration:none;border-color:#c9d4e8;box-shadow:0 6px 20px rgba(37,99,235,.08);transform:translateY(-1px)}
.card h2{margin:0 0 6px;font-size:18px;line-height:1.4}
.card .meta{color:var(--muted);font-size:13px;display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center}
.card .excerpt{color:#4b5563;font-size:14px;margin:8px 0 0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.tag{display:inline-block;background:var(--accent-soft);color:var(--accent);border-radius:6px;padding:1px 8px;font-size:12px;margin-right:4px}
article.doc{background:var(--panel);border:1px solid var(--border);border-radius:var(--radius);padding:34px 40px}
article.doc h1{font-size:28px;margin:0 0 10px;line-height:1.35;letter-spacing:-.3px}
.doc-meta{color:var(--muted);font-size:13px;display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;padding-bottom:18px;border-bottom:1px solid var(--border);margin-bottom:22px}
.doc-body h2{font-size:21px;margin:32px 0 12px;padding-bottom:6px;border-bottom:1px solid var(--border)}
.doc-body h3{font-size:17px;margin:24px 0 10px}
.doc-body h4{font-size:15px;margin:20px 0 8px}
.doc-body p{margin:12px 0}
.doc-body ul,.doc-body ol{padding-left:24px;margin:12px 0}
.doc-body li{margin:6px 0}
.doc-body li.task-item{list-style:none;margin-left:-22px}
.doc-body code{background:var(--code-bg);border-radius:5px;padding:2px 6px;font-size:.88em;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.doc-body pre.code-block{background:#1e2430;color:#e6edf3;border-radius:10px;padding:16px 18px;overflow-x:auto;margin:16px 0;line-height:1.6}
.doc-body pre.code-block code{background:none;color:inherit;padding:0;font-size:13.5px}
.doc-body blockquote{margin:16px 0;padding:8px 16px;border-left:3px solid var(--accent);background:var(--accent-soft);border-radius:0 8px 8px 0;color:#374151}
.doc-body blockquote p{margin:6px 0}
.doc-body hr{border:none;border-top:1px solid var(--border);margin:28px 0}
.doc-body img{max-width:100%;border-radius:8px}
.table-wrap{overflow-x:auto;margin:18px 0}
.doc-body table{border-collapse:collapse;width:100%;font-size:14px}
.doc-body th,.doc-body td{border:1px solid var(--border);padding:8px 12px;text-align:left}
.doc-body th{background:#fafbfc;font-weight:600}
.doc-body tr:nth-child(even) td{background:#fcfcfd}
.wikilink-missing{color:#9ca3af;border-bottom:1px dashed #9ca3af}
.back{display:inline-block;margin-top:26px;font-size:14px}
footer.site{border-top:1px solid var(--border);color:var(--muted);font-size:13px;padding:22px 0;text-align:center}
.empty{color:var(--muted);padding:40px 0;text-align:center}
@media (max-width:640px){
  article.doc{padding:24px 20px}
  .hero h1{font-size:24px}
  article.doc h1{font-size:23px}
}
`.trim();

const js = `
(function(){
  var chips=document.querySelectorAll(".chip[data-tag]");
  var cards=document.querySelectorAll(".card");
  if(!chips.length)return;
  chips.forEach(function(chip){
    chip.addEventListener("click",function(){
      chips.forEach(function(c){c.classList.remove("active")});
      chip.classList.add("active");
      var tag=chip.getAttribute("data-tag");
      cards.forEach(function(card){
        var tags=(card.getAttribute("data-tags")||"").split(",");
        card.style.display=(!tag||tags.indexOf(tag)!==-1)?"":"none";
      });
    });
  });
})();
`.trim();

function layout({ title, content, homeHref = "index.html", relRoot = "" }) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeAttr(SITE_DESC)}">
<link rel="stylesheet" href="${relRoot}style.css">
</head>
<body>
<header class="site">
  <div class="wrap">
    <a class="brand" href="${homeHref}">${escapeHtml(SITE_TITLE)}</a>
    <nav><a href="${homeHref}">全部文章</a></nav>
  </div>
</header>
<main>
  <div class="wrap">
${content}
  </div>
</main>
<footer class="site">
  <div class="wrap">${escapeHtml(SITE_TITLE)} · 由 Obsidian 笔记自动构建</div>
</footer>
<script src="${relRoot}app.js"></script>
</body>
</html>`;
}

/* ------------------------------------------------------------------ */
/* 输出站点                                                            */
/* ------------------------------------------------------------------ */

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

// 静态资源
fs.writeFileSync(path.join(OUT, "style.css"), css);
fs.writeFileSync(path.join(OUT, "app.js"), js);

// 复制图片等资源
for (const file of assetFiles) {
  const rel = path.relative(SRC, file).split(path.sep).join("/");
  const dest = path.join(OUT, "assets", rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(file, dest);
}

// 各文档页
const rendered = [];
for (const doc of docs) {
  const ctx = makeCtx(doc);
  const bodyHtml = renderMarkdown(doc.body, ctx);
  const plain = doc.body
    .replace(/^---[\s\S]*?---\n?/, "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#>*`_~\-\[\]()!|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const excerpt = plain.slice(0, 120);
  rendered.push({ doc, bodyHtml, excerpt });

  const tagsHtml = doc.tags.map((t) => `<span class="tag">#${escapeHtml(t)}</span>`).join("");
  const content = `
<article class="doc">
  <h1>${escapeHtml(doc.title)}</h1>
  <div class="doc-meta">
    ${doc.date ? `<span>${escapeHtml(doc.date)}</span>` : ""}
    ${tagsHtml}
    ${doc.dir ? `<span>${escapeHtml(doc.dir)}</span>` : ""}
  </div>
  <div class="doc-body">
${bodyHtml}
  </div>
  <a class="back" href="index.html">← 返回文章列表</a>
</article>`;
  fs.writeFileSync(
    path.join(OUT, doc.url),
    layout({ title: `${doc.title} · ${SITE_TITLE}`, content, homeHref: "index.html", relRoot: "" })
  );
}

// 首页
const allTags = [...new Set(docs.flatMap((d) => d.tags))].sort();
const chips = [
  `<button class="chip active" data-tag="">全部 ${docs.length}</button>`,
  ...allTags.map((t) => `<button class="chip" data-tag="${escapeAttr(t)}">#${escapeHtml(t)}</button>`),
].join("");

const cards = rendered
  .sort((a, b) => a.doc.title.localeCompare(b.doc.title, "zh"))
  .map(
    ({ doc, excerpt }) => `
  <a class="card" href="${escapeAttr(doc.url)}" data-tags="${escapeAttr(doc.tags.join(","))}">
    <h2>${escapeHtml(doc.title)}</h2>
    <div class="meta">
      ${doc.tags.map((t) => `<span class="tag">#${escapeHtml(t)}</span>`).join("")}
      ${doc.dir ? `<span>${escapeHtml(doc.dir)}</span>` : ""}
    </div>
    <p class="excerpt">${escapeHtml(excerpt)}</p>
  </a>`
  )
  .join("");

const home = `
<section class="hero">
  <h1>${escapeHtml(SITE_TITLE)}</h1>
  <p>共 ${docs.length} 篇公开笔记，按标签筛选。</p>
</section>
${allTags.length ? `<div class="filters">${chips}</div>` : ""}
<div class="cards">${cards || '<p class="empty">public/ 下还没有 Markdown 笔记。</p>'}</div>`;

fs.writeFileSync(path.join(OUT, "index.html"), layout({ title: SITE_TITLE, content: home }));

// 404 兜底
fs.writeFileSync(
  path.join(OUT, "404.html"),
  layout({
    title: `页面不存在 · ${SITE_TITLE}`,
    content: `<section class="hero"><h1>404</h1><p>没有找到这个页面，<a href="index.html">返回首页</a>。</p></section>`,
  })
);

// .nojekyll：跳过 Jekyll 处理，保证以 _ 开头的路径原样发布
fs.writeFileSync(path.join(OUT, ".nojekyll"), "");

console.log(`已构建 ${docs.length} 篇文档 -> ${path.relative(ROOT, OUT) || "."}`);
for (const d of docs) console.log(`  ${d.rel}  ->  ${d.url}`);
