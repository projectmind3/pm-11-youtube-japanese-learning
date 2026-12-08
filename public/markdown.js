(function () {
  'use strict';

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeUrl(url, allowed) {
    var u = String(url).trim();
    if (!u || /[\s\u0000-\u001f\u007f]/.test(u)) return null;
    var m = /^([a-z][a-z0-9+.-]*):/i.exec(u);
    if (!m) return null;
    return allowed.indexOf(m[1].toLowerCase()) >= 0 ? u : null;
  }

  // 行内：先转义，再生成标签。生成的标签暂存为占位符，避免被后续规则改写。
  function renderInline(text) {
    var stash = [];
    function hold(html) {
      stash.push(html);
      return '\u0000' + (stash.length - 1) + '\u0000';
    }

    var s = String(text).replace(/\u0000/g, '');

    // 行内代码
    s = s.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, function (_, __, code) {
      return hold('<code class="md-inline-code">' + escapeHtml(code.trim()) + '</code>');
    });

    s = escapeHtml(s);

    // 图片（仅 http/https）
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]*)\)/g, function (all, alt, url) {
      var u = safeUrl(url, ['http', 'https']);
      if (!u) return all;
      return hold('<img class="md-img" src="' + u + '" alt="' + alt + '" loading="lazy">');
    });

    // 链接（仅 http/https/mailto）
    s = s.replace(/\[([^\]]+)\]\(([^)\s]*)\)/g, function (all, label, url) {
      var u = safeUrl(url, ['http', 'https', 'mailto']);
      if (!u) return label;
      return hold('<a class="md-link" href="' + u + '" target="_blank" rel="noopener noreferrer">') +
        label + hold('</a>');
    });

    s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong class="md-bold">$1</strong>');
    s = s.replace(/\*(?=[^\s*])([\s\S]*?[^\s*])\*/g, '<em class="md-italic">$1</em>');
    s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del class="md-del">$1</del>');

    return s.replace(/\u0000(\d+)\u0000/g, function (_, i) { return stash[+i]; });
  }

  var RE_FENCE = /^\s{0,3}```\s*([^\s`]*)[^`]*$/;
  var RE_HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
  var RE_HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
  var RE_QUOTE = /^\s{0,3}>\s?(.*)$/;
  var RE_LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  var RE_TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

  function splitRow(line) {
    var t = line.trim();
    if (t.charAt(0) === '|') t = t.slice(1);
    if (t.charAt(t.length - 1) === '|' && t.charAt(t.length - 2) !== '\\') t = t.slice(0, -1);
    return t.split(/(?<!\\)\|/).map(function (c) { return c.replace(/\\\|/g, '|').trim(); });
  }

  function isTableStart(lines, i) {
    return i + 1 < lines.length &&
      lines[i].indexOf('|') >= 0 &&
      lines[i + 1].indexOf('|') >= 0 &&
      RE_TABLE_SEP.test(lines[i + 1]);
  }

  function isBlockStart(lines, i) {
    var l = lines[i];
    return RE_FENCE.test(l) || RE_HEADING.test(l) || RE_HR.test(l) ||
      RE_QUOTE.test(l) || RE_LIST.test(l) || isTableStart(lines, i);
  }

  function listTag(marker) {
    return /\d/.test(marker) ? 'ol' : 'ul';
  }

  function renderList(items) {
    var tag = listTag(items[0].marker);
    var out = '<' + tag + ' class="md-list md-' + tag + '">';
    var i = 0;
    while (i < items.length) {
      var item = items[i];
      out += '<li class="md-li">' + renderInline(item.text);
      var children = [];
      i++;
      while (i < items.length && items[i].nested) {
        children.push(items[i]);
        i++;
      }
      if (children.length) {
        var ctag = listTag(children[0].marker);
        out += '<' + ctag + ' class="md-list md-' + ctag + '">';
        children.forEach(function (c) {
          out += '<li class="md-li">' + renderInline(c.text) + '</li>';
        });
        out += '</' + ctag + '>';
      }
      out += '</li>';
    }
    return out + '</' + tag + '>';
  }

  function renderBlocks(lines) {
    var out = [];
    var i = 0;
    var m;

    while (i < lines.length) {
      var line = lines[i];

      if (!line.trim()) { i++; continue; }

      // 围栏代码块
      if ((m = RE_FENCE.exec(line))) {
        var lang = m[1].replace(/[^\w+#.-]/g, '');
        var code = [];
        i++;
        while (i < lines.length && !/^\s{0,3}```\s*$/.test(lines[i])) {
          code.push(lines[i]);
          i++;
        }
        i++; // 跳过结束围栏
        out.push('<pre class="md-code"><code' + (lang ? ' class="language-' + lang + '"' : '') + '>' +
          escapeHtml(code.join('\n')) + '</code></pre>');
        continue;
      }

      if ((m = RE_HEADING.exec(line))) {
        var n = m[1].length;
        out.push('<h' + n + ' class="md-h' + n + '">' + renderInline(m[2]) + '</h' + n + '>');
        i++;
        continue;
      }

      if (RE_HR.test(line)) {
        out.push('<hr class="md-hr">');
        i++;
        continue;
      }

      // 引用（内容递归渲染）
      if (RE_QUOTE.test(line)) {
        var q = [];
        while (i < lines.length && (m = RE_QUOTE.exec(lines[i]))) {
          q.push(m[1]);
          i++;
        }
        out.push('<blockquote class="md-quote">' + renderBlocks(q) + '</blockquote>');
        continue;
      }

      // 表格
      if (isTableStart(lines, i)) {
        var head = splitRow(lines[i]);
        var aligns = splitRow(lines[i + 1]).map(function (c) {
          var l = c.charAt(0) === ':';
          var r = c.charAt(c.length - 1) === ':';
          return l && r ? 'center' : r ? 'right' : l ? 'left' : '';
        });
        i += 2;
        var cell = function (tag, text, idx) {
          var a = aligns[idx] ? ' class="md-align-' + aligns[idx] + '"' : '';
          return '<' + tag + a + '>' + renderInline(text) + '</' + tag + '>';
        };
        var html = '<div class="md-table-wrap"><table class="md-table"><thead><tr>' +
          head.map(function (c, k) { return cell('th', c, k); }).join('') +
          '</tr></thead><tbody>';
        while (i < lines.length && lines[i].trim() && lines[i].indexOf('|') >= 0) {
          var row = splitRow(lines[i]);
          html += '<tr>' + head.map(function (_, k) { return cell('td', row[k] || '', k); }).join('') + '</tr>';
          i++;
        }
        out.push(html + '</tbody></table></div>');
        continue;
      }

      // 列表（可嵌套一层）
      if ((m = RE_LIST.exec(line))) {
        var base = m[1].replace(/\t/g, '    ').length;
        var items = [];
        while (i < lines.length && (m = RE_LIST.exec(lines[i])) && !RE_HR.test(lines[i])) {
          var indent = m[1].replace(/\t/g, '    ').length;
          items.push({ marker: m[2], text: m[3], nested: items.length > 0 && indent > base });
          i++;
        }
        out.push(renderList(items));
        continue;
      }

      // 段落
      var para = [line];
      i++;
      while (i < lines.length && lines[i].trim() && !isBlockStart(lines, i)) {
        para.push(lines[i]);
        i++;
      }
      out.push('<p class="md-p">' + para.map(function (l) {
        return renderInline(l.trim());
      }).join('<br>') + '</p>');
    }

    return out.join('\n');
  }

  function renderMarkdown(text) {
    if (text === null || text === undefined) return '';
    var lines = String(text).replace(/\r\n?/g, '\n').split('\n');
    return renderBlocks(lines);
  }

  if (typeof window !== 'undefined') window.renderMarkdown = renderMarkdown;
  if (typeof module !== 'undefined' && module.exports) module.exports = renderMarkdown;
  if (typeof module !== 'undefined' && module.exports) module.exports.renderMarkdown = renderMarkdown;
})();
