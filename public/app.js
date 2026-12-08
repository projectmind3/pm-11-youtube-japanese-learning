(function () {
  'use strict';

  var MAX_FILE_BYTES = 2 * 1024 * 1024;
  var app = document.getElementById('app');
  var renderToken = 0;

  function el(tag, opts, children) {
    var node = document.createElement(tag);
    opts = opts || {};
    Object.keys(opts).forEach(function (k) {
      if (k === 'text') node.textContent = opts[k];
      else if (k === 'class') node.className = opts[k];
      else node.setAttribute(k, opts[k]);
    });
    (children || []).forEach(function (c) { if (c) node.appendChild(c); });
    return node;
  }

  function clear() { app.textContent = ''; }

  /* ---------- 服务器接口（/api/records） ---------- */
  var API = '/api/records';

  function request(method, path, body) {
    var opts = { method: method, cache: 'no-store', headers: { 'Content-Type': 'application/json' } };
    if (body !== undefined) opts.body = JSON.stringify(body);
    return fetch(path, opts).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
        if (!res.ok) {
          throw new Error((data && data.error) || ('服务器请求失败（' + res.status + '）'));
        }
        return data;
      });
    }, function () {
      throw new Error('无法连接服务器，请检查网络后重试');
    });
  }

  var store = {
    list: function () {
      return request('GET', API);
    },
    get: function (id) {
      return request('GET', API + '/' + encodeURIComponent(id)).catch(function (e) {
        throw (e && /（404）|不存在/.test(e.message)) ? new Error('记录不存在') : e;
      });
    },
    create: function (data) {
      return request('POST', API, data);
    },
    update: function (id, data) {
      return request('PUT', API + '/' + encodeURIComponent(id), data);
    },
    remove: function (id) {
      return request('DELETE', API + '/' + encodeURIComponent(id));
    }
  };

  function isYoutubeUrl(s) {
    var u;
    try { u = new URL(s); } catch (e) { return false; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    var h = u.hostname.toLowerCase();
    return h === 'youtu.be' || h === 'youtube.com' || /\.youtube\.com$/.test(h) || /\.youtu\.be$/.test(h);
  }

  function fmtTime(v) {
    if (!v) return '';
    var d = new Date(v);
    if (isNaN(d.getTime())) return String(v);
    function p(n) { return n < 10 ? '0' + n : '' + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function safeHref(u) { return isYoutubeUrl(u) ? u : null; }

  function videoLink(url) {
    if (!url) return null;
    var href = safeHref(url);
    if (!href) return el('span', { text: url });
    return el('a', { href: href, target: '_blank', rel: 'noopener noreferrer', text: url });
  }

  function errorBox(msg, retry) {
    var box = el('div', { class: 'notice' });
    box.appendChild(el('div', { class: 'error-msg', text: msg }));
    if (retry) {
      var b = el('button', { type: 'button', class: 'btn', text: '重试' });
      b.addEventListener('click', retry);
      box.appendChild(b);
    }
    return box;
  }

  /* ---------- 列表 ---------- */
  function showList() {
    var token = ++renderToken;
    clear();
    app.appendChild(el('h1', { class: 'page-title', text: '翻译记录' }));
    var add = el('a', { href: '#/new', class: 'btn btn-primary', text: '新增' });
    app.appendChild(el('div', { class: 'toolbar' }, [add]));
    var body = el('div');
    app.appendChild(body);

    function load() {
      body.textContent = '';
      body.appendChild(el('div', { class: 'notice', text: '加载中…' }));
      store.list().then(function (list) {
        if (token !== renderToken) return;
        body.textContent = '';
        if (!Array.isArray(list) || !list.length) {
          body.appendChild(el('div', { class: 'notice', text: '还没有记录，点击“新增”创建第一条。' }));
          return;
        }
        list.forEach(function (r) {
          var card = el('a', { href: '#/view/' + encodeURIComponent(r.id), class: 'card' });
          card.appendChild(el('div', { class: 'card-name', text: r.name || '未命名' }));
          if (r.url) card.appendChild(el('div', { class: 'card-meta', text: r.url }));
          var meta = el('div', { class: 'card-meta' });
          meta.appendChild(el('span', {
            class: 'badge ' + (r.hasMd ? 'badge-yes' : 'badge-no'),
            text: r.hasMd ? '已上传翻译' : '未上传翻译'
          }));
          if (r.updatedAt) meta.appendChild(document.createTextNode(' 更新于 ' + fmtTime(r.updatedAt)));
          card.appendChild(meta);
          body.appendChild(card);
        });
      }).catch(function (err) {
        if (token !== renderToken) return;
        body.textContent = '';
        body.appendChild(errorBox(err.message, load));
      });
    }
    load();
  }

  /* ---------- 表单 ---------- */
  function showForm(id) {
    var token = ++renderToken;
    clear();
    app.appendChild(el('h1', { class: 'page-title', text: id ? '编辑记录' : '新增记录' }));
    var holder = el('div');
    app.appendChild(holder);

    if (!id) { buildForm(holder, null, token); return; }

    function load() {
      holder.textContent = '';
      holder.appendChild(el('div', { class: 'notice', text: '加载中…' }));
      store.get(id).then(function (rec) {
        if (token !== renderToken) return;
        holder.textContent = '';
        buildForm(holder, rec, token);
      }).catch(function (err) {
        if (token !== renderToken) return;
        holder.textContent = '';
        holder.appendChild(errorBox(err.message, load));
        holder.appendChild(el('a', { href: '#/', class: 'btn', text: '返回' }));
      });
    }
    load();
  }

  function buildForm(holder, rec, token) {
    var state = { mdName: rec ? (rec.mdName || '') : '', mdText: rec ? (rec.mdText || '') : '' };
    var form = el('form', { novalidate: 'novalidate' });
    var errBox = el('div', { class: 'error-msg', hidden: 'hidden' });

    var nameInput = el('input', { type: 'text', id: 'f-name', class: 'input', autocomplete: 'off' });
    nameInput.value = rec ? (rec.name || '') : '';
    var urlInput = el('input', { type: 'url', id: 'f-url', class: 'input', placeholder: 'https://www.youtube.com/watch?v=…', autocomplete: 'off' });
    urlInput.value = rec ? (rec.url || '') : '';
    var urlErr = el('div', { class: 'field-error', hidden: 'hidden' });

    var fileInput = el('input', { type: 'file', id: 'f-file', class: 'file-input', accept: '.md,.markdown,text/markdown,text/plain' });
    var pickBtn = el('button', { type: 'button', class: 'btn' });
    var removeBtn = el('button', { type: 'button', class: 'btn', text: '移除' });
    var fileName = el('div', { class: 'file-name' });
    var fileErr = el('div', { class: 'field-error', hidden: 'hidden' });

    function refreshFile() {
      var has = !!state.mdText;
      pickBtn.textContent = has ? '替换文件' : '选择文件';
      fileName.textContent = has ? ('已选择：' + (state.mdName || '翻译.md')) : '未选择文件';
      removeBtn.hidden = !has;
    }
    refreshFile();

    pickBtn.addEventListener('click', function () { fileInput.click(); });
    removeBtn.addEventListener('click', function () {
      state.mdName = ''; state.mdText = ''; fileInput.value = '';
      fileErr.hidden = true;
      refreshFile();
    });
    fileInput.addEventListener('change', function () {
      fileErr.hidden = true;
      var f = fileInput.files && fileInput.files[0];
      if (!f) return;
      if (!/\.(md|markdown)$/i.test(f.name)) {
        fileErr.textContent = '请选择 .md 或 .markdown 文件';
        fileErr.hidden = false; fileInput.value = ''; return;
      }
      if (f.size > MAX_FILE_BYTES) {
        fileErr.textContent = '文件太大，请选择不超过 2MB 的文件';
        fileErr.hidden = false; fileInput.value = ''; return;
      }
      var reader = new FileReader();
      reader.onload = function () {
        state.mdName = f.name; state.mdText = String(reader.result || '');
        refreshFile();
      };
      reader.onerror = function () {
        fileErr.textContent = '读取文件失败，请重试';
        fileErr.hidden = false;
      };
      reader.readAsText(f, 'UTF-8');
    });

    function field(labelText, labelFor, children) {
      return el('div', { class: 'form-field' }, [el('label', { for: labelFor, text: labelText })].concat(children));
    }
    form.appendChild(errBox);
    form.appendChild(field('名称', 'f-name', [nameInput]));
    form.appendChild(field('YouTube 视频链接', 'f-url', [urlInput, urlErr,
      el('div', { class: 'field-hint', text: '可留空；支持 youtube.com 或 youtu.be 链接' })]));
    form.appendChild(field('翻译文件（.md / .markdown）', 'f-file', [
      el('div', { class: 'file-row' }, [pickBtn, removeBtn, fileInput, fileName]), fileErr]));

    var saveBtn = el('button', { type: 'submit', class: 'btn btn-primary', text: '保存' });
    var cancel = el('a', { href: '#/', class: 'btn', text: '取消' });
    var actions = el('div', { class: 'form-actions' }, [saveBtn, cancel]);
    var delBtn = null;
    if (rec) {
      delBtn = el('button', { type: 'button', class: 'btn btn-danger', text: '删除' });
      actions.appendChild(delBtn);
    }
    form.appendChild(actions);

    function busy(b) {
      saveBtn.disabled = b;
      if (delBtn) delBtn.disabled = b;
      saveBtn.textContent = b ? '处理中…' : '保存';
    }
    function showErr(msg) { errBox.textContent = msg; errBox.hidden = false; }

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (saveBtn.disabled) return;
      errBox.hidden = true; urlErr.hidden = true;
      var url = urlInput.value.trim();
      if (url && !isYoutubeUrl(url)) {
        urlErr.textContent = '请输入有效的 YouTube 链接（youtube.com 或 youtu.be，http/https）';
        urlErr.hidden = false; urlInput.focus(); return;
      }
      var payload = { name: nameInput.value.trim(), url: url, mdName: state.mdName, mdText: state.mdText };
      busy(true);
      var p = rec ? store.update(rec.id, payload) : store.create(payload);
      p.then(function () {
        location.hash = '#/';
      }).catch(function (err) {
        if (token !== renderToken) return;
        busy(false);
        showErr(err.message);
      });
    });

    if (delBtn) {
      delBtn.addEventListener('click', function () {
        if (delBtn.disabled) return;
        if (!window.confirm('确定要删除这条记录吗？删除后无法恢复。')) return;
        errBox.hidden = true;
        busy(true);
        store.remove(rec.id).then(function () {
          location.hash = '#/';
        }).catch(function (err) {
          if (token !== renderToken) return;
          busy(false);
          showErr(err.message);
        });
      });
    }
    holder.appendChild(form);
  }

  /* ---------- 详情 ---------- */
  function renderMd(container, text) {
    if (typeof window.renderMarkdown === 'function') {
      try {
        container.innerHTML = window.renderMarkdown(text); // renderMarkdown 负责返回已转义的安全 HTML
        return;
      } catch (e) { container.textContent = ''; }
    }
    container.appendChild(el('pre', { text: text }));
  }

  function showView(id) {
    var token = ++renderToken;
    clear();
    var holder = el('div');
    app.appendChild(holder);

    function load() {
      holder.textContent = '';
      holder.appendChild(el('div', { class: 'notice', text: '加载中…' }));
      store.get(id).then(function (rec) {
        if (token !== renderToken) return;
        holder.textContent = '';
        holder.appendChild(el('h1', { class: 'page-title', text: rec.name || '未命名' }));
        holder.appendChild(el('div', { class: 'toolbar' }, [
          el('a', { href: '#/', class: 'btn', text: '返回' }),
          el('a', { href: '#/edit/' + encodeURIComponent(rec.id), class: 'btn btn-primary', text: '编辑' })
        ]));
        var link = videoLink(rec.url);
        if (link) {
          var p = el('p', { class: 'view-link' });
          p.appendChild(document.createTextNode('视频：'));
          p.appendChild(link);
          holder.appendChild(p);
        }
        if (rec.mdText) {
          var body = el('div', { class: 'markdown-body' });
          renderMd(body, rec.mdText);
          holder.appendChild(body);
        } else {
          holder.appendChild(el('div', { class: 'notice', text: '还没有上传翻译' }));
        }
      }).catch(function (err) {
        if (token !== renderToken) return;
        holder.textContent = '';
        holder.appendChild(errorBox(err.message, load));
        holder.appendChild(el('a', { href: '#/', class: 'btn', text: '返回' }));
      });
    }
    load();
  }

  /* ---------- 路由 ---------- */
  function route() {
    var h = location.hash || '#/';
    var m;
    if (h === '#/' || h === '#' || h === '') showList();
    else if (h === '#/new') showForm(null);
    else if ((m = /^#\/edit\/(.+)$/.exec(h))) showForm(decodeURIComponent(m[1]));
    else if ((m = /^#\/view\/(.+)$/.exec(h))) showView(decodeURIComponent(m[1]));
    else showList();
    window.scrollTo(0, 0);
  }

  window.addEventListener('hashchange', route);
  route();
})();
